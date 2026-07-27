import pkg from "@prisma/client";
const { PrismaClient } = pkg;
import type { Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { config } from "../config/index.js";

// See order.repository.ts for why this reads config.databaseUrl, not
// process.env.DATABASE_URL directly. Exported so worker-health.service.ts
// can reuse this exact pool for its readiness ping.
const adapter = new PrismaPg({ connectionString: config.databaseUrl });
export const prisma = new PrismaClient({ adapter });

export interface OutboxEventInput {
  eventId: string;
  routingKey: string;
  payload: Prisma.InputJsonValue;
  requestId: string;
}

export class OutboxRepository {
  /** Reads a batch of not-yet-published rows, oldest first — what the
   * outbox publisher's poll loop calls every tick. */
  async findUnpublished(limit = 20) {
    return prisma.outboxEvent.findMany({
      where: { publishedAt: null },
      orderBy: { createdAt: "asc" },
      take: limit,
    });
  }

  /** The outbox_backlog gauge's data source (see metrics-outbox.ts) —
   * how many rows are currently waiting to be published. */
  async countUnpublished(): Promise<number> {
    return prisma.outboxEvent.count({ where: { publishedAt: null } });
  }

  async markPublished(id: string) {
    return prisma.outboxEvent.update({
      where: { id },
      data: { publishedAt: new Date() },
    });
  }

  /** Publishing failed (RabbitMQ unreachable, etc.) — the row is
   * deliberately left with publishedAt: null so the next poll cycle
   * retries it; attempts/lastError are purely diagnostic. */
  async recordFailedAttempt(id: string, error: string) {
    return prisma.outboxEvent.update({
      where: { id },
      data: { attempts: { increment: 1 }, lastError: error },
    });
  }
}
