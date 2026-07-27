import amqp, { Channel, RecoveringChannelModel } from 'amqplib';
import { context, propagation, trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { logger } from '../config/logger.js';
import { OutboxRepository } from '../repositories/outbox.repository.js';
import { validateEvent, SchemaContractViolationError } from '../events/schema-validator.js';
import { tracer } from '../config/tracing-worker.js';
import { meter } from '../config/metrics-worker.js';
import { config } from '../config/index.js';

const RABBITMQ_URL = config.rabbitmqUrl;
// Same exchange every saga participant publishes to and consumes from —
// redeclared here rather than imported from ../events/publisher.js,
// since this poller is a genuinely separate OS process (its own
// RabbitMQ connection, its own channel) even though it currently lives
// in the same package.
const EXCHANGE = 'saga-events';
const POLL_INTERVAL_MS = 1000;
const BATCH_SIZE = 20;

const outboxRepository = new OutboxRepository();

const outboxPublishSuccessTotal = meter.createCounter('outbox_publish_success_total', {
  description: 'Outbox rows successfully published to RabbitMQ',
});
const outboxPublishFailureTotal = meter.createCounter('outbox_publish_failure_total', {
  description: 'Outbox publish attempts that failed (schema violation or broker unreachable)',
});
// Generic "how many events are actually moving through this system"
// counter, for Dashboard 3 (Messaging) — see payment-service's
// events_published_total for the full rationale. Distinct from
// outbox_publish_success_total above: that one is specifically about
// the outbox's own reliability story (did this row make it out); this
// one is the uniform per-routing-key count Dashboard 3 sums across
// every producer in the system, outbox or not.
const eventsPublishedTotal = meter.createCounter('events_published_total', {
  description: 'Events successfully published to RabbitMQ',
});
// Gauge, not a counter — this is current state ("how many rows are
// waiting right now"), which can go up or down, unlike the two counters
// above. Observable (callback-based) rather than something code calls
// .add()/.set() on: the SDK asks for the current value on its own export
// schedule, so the source of truth stays "whatever's actually in
// outbox_events right now" instead of something that could drift out of
// sync with the database.
meter.createObservableGauge('outbox_backlog', {
  description: 'Outbox rows not yet published',
}).addCallback(async (observableResult) => {
  const backlog = await outboxRepository.countUnpublished();
  observableResult.observe(backlog);
});

let channel: Channel | null = null;
let connectionModel: RecoveringChannelModel | null = null;
let pollIntervalHandle: ReturnType<typeof setInterval> | null = null;
let pollInFlight = false;
// Set at the end of every pollOnce() call (success or failure — this
// just proves the loop itself is still ticking, not that publishing is
// succeeding), read by the worker's /health/ready to distinguish "the
// process is alive but its poll loop has silently died" from "actually
// healthy". A stuck loop with no crash is exactly the kind of failure a
// simple RabbitMQ-connected check alone would miss.
let lastPollAt: number | null = null;

export function isOutboxRabbitMQConnected(): boolean {
  return channel !== null;
}

export function isOutboxLoopRunning(): boolean {
  return lastPollAt !== null && Date.now() - lastPollAt < POLL_INTERVAL_MS * 5;
}

async function setupChannel(model: RecoveringChannelModel): Promise<void> {
  const ch = await model.createChannel();
  await ch.assertExchange(EXCHANGE, 'topic', { durable: true });
  channel = ch;
  logger.info({ exchange: EXCHANGE }, 'outbox publisher: RabbitMQ channel ready');
}

// One poll cycle: read a batch of unpublished rows, try to publish each,
// mark it published on success. On failure — including "RabbitMQ isn't
// connected at all right now" — the row is simply left untouched
// (publishedAt stays null), so the next tick picks it up again. That's
// the entire reliability story: no retry counters to manage here, no
// special "is the broker back yet" logic — just "did this row get
// published successfully or not", asked every second.
async function pollOnce(): Promise<void> {
  lastPollAt = Date.now();
  if (!channel) {
    return;
  }

  pollInFlight = true;
  try {
    await pollOnceInner();
  } finally {
    pollInFlight = false;
  }
}

async function pollOnceInner(): Promise<void> {
  // Re-checked here (pollOnce() above already confirmed it) purely so
  // TypeScript can narrow `channel` to non-null for the closure below —
  // it's a mutable module-level variable, so narrowing doesn't carry
  // across the pollOnce()/pollOnceInner() function boundary on its own.
  if (!channel) {
    return;
  }
  const activeChannel = channel;

  const rows = await outboxRepository.findUnpublished(BATCH_SIZE);
  for (const row of rows) {
    // The original HTTP request's span (order.service.ts) is long gone
    // by now — possibly seconds and always a different process — so
    // there's nothing "active" to build on. row.traceContext is what it
    // left behind specifically so this moment can pick the trace back
    // up: extract it into a parent context, then this span becomes a
    // child of that original request, and the AMQP headers we inject
    // into below carry *this* span's context onward to the consumer.
    const traceContextCarrier = (row.traceContext as Record<string, string> | null) ?? {};
    const parentContext = propagation.extract(context.active(), traceContextCarrier);
    const span = tracer.startSpan(
      `outbox publish ${row.routingKey}`,
      {
        kind: SpanKind.PRODUCER,
        attributes: { 'messaging.system': 'rabbitmq', 'messaging.destination': row.routingKey, 'event.id': row.eventId },
      },
      parentContext
    );

    await context.with(trace.setSpan(parentContext, span), async () => {
      try {
        // Defense-in-depth: this row was already validated at
        // construction time (see order.service.ts), but revalidating
        // right at the publish boundary catches anything that slipped
        // past that — corruption, a future code path that writes to
        // outbox_events without going through the validated one, etc.
        // A real contract violation here (vs. a RabbitMQ blip) is a
        // bug, not something a retry will ever fix, so it's logged at
        // error level below rather than the routine warn used for
        // connectivity failures.
        const payload = row.payload as Record<string, unknown>;
        validateEvent(row.routingKey, payload.schemaVersion as number, payload);

        const headers: Record<string, string> = { 'x-request-id': row.requestId };
        propagation.inject(trace.setSpan(context.active(), span), headers);

        activeChannel.publish(EXCHANGE, row.routingKey, Buffer.from(JSON.stringify(row.payload)), {
          contentType: 'application/json',
          persistent: true,
          headers,
        });
        await outboxRepository.markPublished(row.id);
        outboxPublishSuccessTotal.add(1, { routing_key: row.routingKey });
        eventsPublishedTotal.add(1, { routing_key: row.routingKey });
        logger.info(
          { outboxId: row.id, eventId: row.eventId, routingKey: row.routingKey },
          'outbox event published'
        );
      } catch (err) {
        span.recordException(err as Error);
        span.setStatus({ code: SpanStatusCode.ERROR });
        outboxPublishFailureTotal.add(1, { routing_key: row.routingKey });
        await outboxRepository.recordFailedAttempt(row.id, (err as Error).message);
        if (err instanceof SchemaContractViolationError) {
          logger.error(
            { outboxId: row.id, eventId: row.eventId, err: err.message },
            'outbox row failed schema contract validation — will keep retrying, but this will not fix itself'
          );
        } else {
          logger.warn(
            { outboxId: row.id, eventId: row.eventId, err: (err as Error).message },
            'outbox publish attempt failed, will retry next poll cycle'
          );
        }
      } finally {
        span.end();
      }
    });
  }
}

export function startOutboxPublisher(): void {
  amqp
    .connect(RABBITMQ_URL, { recovery: true })
    .then(async (model) => {
      logger.info({ url: RABBITMQ_URL }, 'outbox publisher: connected to RabbitMQ');
      connectionModel = model;
      await setupChannel(model);

      model.on('connect', () => {
        logger.info('outbox publisher: RabbitMQ reconnected, re-establishing channel');
        setupChannel(model).catch((err) =>
          logger.error({ err: (err as Error).message }, 'outbox publisher: failed to re-establish channel')
        );
      });
      model.on('disconnect', (err: Error) => {
        channel = null;
        logger.warn(
          { err: err?.message },
          'outbox publisher: RabbitMQ disconnected — publishing paused, rows stay pending until reconnected'
        );
      });
      model.on('reconnect-failed', (err: Error) => {
        logger.error({ err: err?.message }, 'outbox publisher: RabbitMQ gave up reconnecting');
      });
      // Node's EventEmitter throws (crashing the process) if an 'error'
      // event has no listener — this is what actually killed this
      // process live: an "Unexpected close" with no handler here crashed
      // it silently, and since tsx watch only respawns on file changes
      // (not on crashes), it just stayed dead — outbox_events rows piled
      // up unpublished with nothing polling them, defeating the entire
      // point of the outbox pattern. 'disconnect' above already covers
      // the reconnect story; this only stops the event itself from
      // taking the process down.
      model.on('error', (err: Error) => {
        logger.warn({ err: err?.message }, 'outbox publisher: RabbitMQ connection error');
      });
    })
    .catch((err) => {
      logger.warn(
        { err: (err as Error).message },
        'outbox publisher: initial RabbitMQ connection failed — will keep polling and pick up once connected'
      );
    });

  pollIntervalHandle = setInterval(() => {
    pollOnce().catch((err) => logger.error({ err: (err as Error).message }, 'outbox poll cycle failed'));
  }, POLL_INTERVAL_MS);
  logger.info({ intervalMs: POLL_INTERVAL_MS }, 'outbox publisher: polling started');
}

// Called during graceful shutdown: stop scheduling new poll cycles
// first, then wait for whatever pollOnce() invocation is already
// in-flight to finish (it's making RabbitMQ publishes and Postgres
// writes — not something to cut off mid-batch) before closing the
// connection. Bounded by a timeout since a stuck poll shouldn't block
// process exit forever.
export async function stopOutboxPublisher(): Promise<void> {
  if (pollIntervalHandle) {
    clearInterval(pollIntervalHandle);
    pollIntervalHandle = null;
  }

  const drainDeadline = Date.now() + 5000;
  while (pollInFlight && Date.now() < drainDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  channel = null;
  if (connectionModel) {
    await connectionModel.close();
    connectionModel = null;
  }
}
