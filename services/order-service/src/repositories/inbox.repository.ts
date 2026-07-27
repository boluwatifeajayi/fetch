import pkg from "@prisma/client";
const { PrismaClient, Prisma } = pkg;
import type { Prisma as PrismaTypes } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { config } from "../config/index.js";

// See order.repository.ts for why this reads config.databaseUrl, not
// process.env.DATABASE_URL directly.
const adapter = new PrismaPg({ connectionString: config.databaseUrl });
// Exported so worker.ts's shutdown sequence can $disconnect() this pool
// too — a genuinely separate PrismaClient from outbox.repository.ts's,
// not just a different repository over the same instance.
export const prisma = new PrismaClient({ adapter });

export type ClaimOutcome = "claimed" | "duplicate";

export class InboxRepository {
  /** Entry gate for the inbox pattern: any status other than PROCESSED
   * (RECEIVED, PROCESSING — a prior attempt crashed before completing,
   * or FAILED) is treated as safe and expected to reattempt. Race-safe
   * against concurrent redeliveries of the same eventId via the unique
   * constraint — a losing concurrent create() throws P2002, treated the
   * same as an already-PROCESSED duplicate. */
  async claim(eventId: string, routingKey: string, payload: PrismaTypes.InputJsonValue): Promise<ClaimOutcome> {
    const existing = await prisma.inboxEvent.findUnique({ where: { eventId } });
    if (existing) {
      if (existing.status === "PROCESSED") return "duplicate";
      await prisma.inboxEvent.update({
        where: { eventId },
        data: { status: "PROCESSING", attempts: { increment: 1 } },
      });
      return "claimed";
    }

    try {
      await prisma.inboxEvent.create({
        data: { eventId, routingKey, payload, status: "PROCESSING", attempts: 1 },
      });
      return "claimed";
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        return "duplicate";
      }
      throw err;
    }
  }

  async complete(eventId: string): Promise<void> {
    await prisma.inboxEvent.update({
      where: { eventId },
      data: { status: "PROCESSED", processedAt: new Date() },
    });
  }

  /** Best-effort, for operational visibility — never throws, since a
   * failure to *record* a failure shouldn't crash the caller's own
   * error-handling path. */
  async fail(eventId: string, error: string): Promise<void> {
    await prisma.inboxEvent
      .update({ where: { eventId }, data: { status: "FAILED", lastError: error } })
      .catch(() => {});
  }
}
