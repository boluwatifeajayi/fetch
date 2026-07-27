// Validates event payloads against the shared JSON Schema contracts in
// /shared/events at the repo root — the single source of truth every
// service (Node and Python) validates against, rather than each service
// defining order.created's shape in its own head.
//
// Two call sites use this in order-service:
// - order.service.ts (order.created) and publisher.ts's publish()
//   (order.confirmed/order.cancelled), producer-side: an event that
//   doesn't match its own contract is never published — fail fast,
//   before RabbitMQ (or, for order.created, the outbox table) ever sees
//   it. poller.ts also revalidates right before the actual RabbitMQ
//   publish, as a defense-in-depth check on the outbox boundary itself.
// - consumer.ts, consumer-side: an extra safety net in case another
//   producer bypasses validation or an older service is still running.
//
// Not shared code with notification-service's identical-in-spirit
// module — same convention (routingKey + schemaVersion -> compiled
// validator, cached), same underlying schema files, separate per-service
// glue, matching how publisher.ts/consumer.ts are already duplicated per
// service in this system.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Named import, not `import Ajv from "ajv"` — under real ESM (NodeNext
// resolution) the default import resolves to ajv's module namespace
// object rather than the constructable class (a CJS-interop gotcha, same
// family as @prisma/client's elsewhere in this codebase, different fix:
// ajv's .d.ts exports the class by name too, so importing it that way
// sidesteps the default-export interop entirely).
import { Ajv } from 'ajv';
import type { ValidateFunction } from 'ajv';
import { metrics } from '@opentelemetry/api';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// services/order-service/src/events -> repo root is 4 levels up
// (events -> src -> order-service -> services -> fetch) — true in local
// dev, where this file runs from inside the actual monorepo checkout,
// but NOT inside a Docker image: the build only copies this one
// service's directory, so the same relative climb runs out of parent
// directories entirely. SCHEMA_DIR lets the Dockerfile override this
// with wherever it actually staged a copy of shared/events instead of
// trying to recreate the exact same directory depth artificially.
const SCHEMA_DIR = process.env.SCHEMA_DIR || path.resolve(__dirname, '../../../../shared/events');

const ajv = new Ajv({ allErrors: true });
const compiledValidators = new Map<string, ValidateFunction>();

// metrics.getMeter() here, not an imported `meter` singleton from
// config/metrics.js — this module is loaded by BOTH the API process
// (config/metrics.js, service.name "order-service") AND the separate
// worker process via poller.ts/consumer.ts (config/metrics-worker.js,
// service.name "order-service-worker"). Importing one specific config's
// pre-bound meter would
// hardcode the wrong provider whenever this file loads inside the
// *other* process — setGlobalMeterProvider() last-write-wins
// process-wide, so it would silently relabel every metric that process
// creates afterward, not just this module's own. The @opentelemetry/api
// package's getMeter() is designed to always defer to whichever
// provider is currently globally registered in the calling process,
// which is what actually keeps this correct in both.
const meter = metrics.getMeter('schema-validator');

// Both fed by the one choke point every event in this service passes
// through (validateEvent below), producer and consumer side alike.
const contractValidationFailuresTotal = meter.createCounter('contract_validation_failures_total', {
  description: 'Events rejected by JSON Schema contract validation',
});
const eventSchemaVersionTotal = meter.createCounter('event_schema_version_total', {
  description: 'Events that passed contract validation, by routing key and schema version',
});

// Only the routing keys this service actually publishes or consumes need
// an entry — an event type with no schema registered here is a bug to
// fix (add the schema and register it), not something to silently skip.
const SCHEMA_INDEX: Record<string, Record<number, string>> = {
  'order.created': { 2: 'order.created.v2.schema.json' },
  'order.confirmed': { 1: 'order.confirmed.v1.schema.json' },
  'order.cancelled': { 1: 'order.cancelled.v1.schema.json' },
  'driver.assigned': { 1: 'driver.assigned.v1.schema.json' },
  'payment.refunded': { 1: 'payment.refunded.v1.schema.json' },
};

export class SchemaContractViolationError extends Error {}

function loadValidator(schemaFile: string): ValidateFunction {
  let validator = compiledValidators.get(schemaFile);
  if (validator) return validator;
  const schema = JSON.parse(readFileSync(path.join(SCHEMA_DIR, schemaFile), 'utf-8'));
  validator = ajv.compile(schema);
  compiledValidators.set(schemaFile, validator);
  return validator;
}

export function validateEvent(routingKey: string, schemaVersion: number, payload: unknown): void {
  const versions = SCHEMA_INDEX[routingKey];
  if (!versions) {
    contractValidationFailuresTotal.add(1, { routing_key: routingKey, reason: 'unregistered_routing_key' });
    throw new SchemaContractViolationError(`no schema contract registered for routing key '${routingKey}'`);
  }
  const schemaFile = versions[schemaVersion];
  if (!schemaFile) {
    contractValidationFailuresTotal.add(1, { routing_key: routingKey, reason: 'unregistered_version' });
    throw new SchemaContractViolationError(
      `no schema contract registered for ${routingKey} schemaVersion ${schemaVersion} ` +
        `(known versions: ${Object.keys(versions).join(', ')})`
    );
  }
  const validate = loadValidator(schemaFile);
  if (!validate(payload)) {
    contractValidationFailuresTotal.add(1, { routing_key: routingKey, reason: 'schema_mismatch' });
    const errors = (validate.errors || [])
      .map((e) => `${e.instancePath || '(root)'} ${e.message}`)
      .join('; ');
    throw new SchemaContractViolationError(`${routingKey} v${schemaVersion} failed schema validation: ${errors}`);
  }

  eventSchemaVersionTotal.add(1, { routing_key: routingKey, schema_version: String(schemaVersion) });
}
