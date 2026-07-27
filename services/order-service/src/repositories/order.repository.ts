// Default import + destructure, not `import { PrismaClient } from "@prisma/client"`:
// under real ESM (this package.json has "type": "module"), Node can't
// statically detect @prisma/client's named CJS exports, and throws
// "Named export 'PrismaClient' not found" at runtime (Node 20, used in
// our Docker image — tsx and newer local Node versions mask this).
import pkg from "@prisma/client";
const { PrismaClient } = pkg;
import type { OrderStatus, Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { context, trace, SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { tracer } from "../config/tracing.js";
import { config } from "../config/index.js";

// Prisma 7 requires an explicit driver adapter (no more implicit
// env-var URL reading at construction time). Reads from config, not
// process.env.DATABASE_URL directly, so a missing/malformed URL is
// caught by config/index.ts's startup validation.
const adapter = new PrismaPg({ connectionString: config.databaseUrl });
// Exported so health.service.ts can reuse this exact pool for its
// readiness ping instead of opening a second connection just to ask
// "is Postgres up" — inbox.repository.ts/outbox.repository.ts each
// have their own separate PrismaClient, but any one of them answers
// the same yes/no question for readiness purposes.
export const prisma = new PrismaClient({ adapter });

export interface CreateOrderItemInput {
  menuItemId: string;
  nameSnapshot: string;
  priceSnapshot: Prisma.Decimal | number;
  quantity: number;
}

export interface CreateOutboxEventInput {
  eventId: string;
  routingKey: string;
  payload: Prisma.InputJsonValue;
  requestId: string;
  // Captured by order.service.ts at construction time, read back out by
  // the outbox-publisher (src/outbox/poller.ts) at actual-publish time —
  // see the traceContext field's own doc comment in schema.prisma.
  traceContext?: Prisma.InputJsonValue;
}

export class OrderRepository {
  // id is caller-supplied (not @default(cuid())'s implicit generation)
  // because the outbox event's payload needs the order's id *before*
  // the insert happens — both rows are written in one transaction, so
  // there's no "create the order, then find out its id, then write the
  // event" step in between where a crash could lose the event.
  async create(
    data: {
      id: string;
      userId: string;
      restaurantId: string;
      totalAmount: Prisma.Decimal | number;
      items: CreateOrderItemInput[];
    },
    outboxEvent: CreateOutboxEventInput
  ) {
    const span = tracer.startSpan("db.order.create", {
      kind: SpanKind.CLIENT,
      attributes: { "db.system": "postgresql", "db.operation": "INSERT", "order.id": data.id },
    });
    return context.with(trace.setSpan(context.active(), span), async () => {
      try {
        return await prisma.$transaction(async (tx) => {
          const order = await tx.order.create({
            data: {
              id: data.id,
              userId: data.userId,
              restaurantId: data.restaurantId,
              totalAmount: data.totalAmount,
              items: {
                create: data.items,
              },
            },
            include: { items: true },
          });
          await tx.outboxEvent.create({ data: outboxEvent });
          return order;
        });
      } catch (err) {
        span.recordException(err as Error);
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw err;
      } finally {
        span.end();
      }
    });
  }

  async findById(id: string) {
    return prisma.order.findUnique({
      where: { id },
      include: { items: true },
    });
  }

  async findByUserId(userId: string) {
    return prisma.order.findMany({
      where: { userId },
      include: { items: true },
      orderBy: { createdAt: "desc" },
    });
  }

  async updateStatus(id: string, status: OrderStatus) {
    return prisma.order.update({
      where: { id },
      data: { status },
      include: { items: true },
    });
  }
}
