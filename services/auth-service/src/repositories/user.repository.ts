// Default import + destructure, not `import { PrismaClient } from "@prisma/client"`:
// under real ESM (this package.json has "type": "module"), Node can't
// statically detect @prisma/client's named CJS exports, and throws
// "Named export 'PrismaClient' not found" at runtime (Node 20, used in
// our Docker image — tsx and newer local Node versions mask this). Same
// fix as order-service's order.repository.ts.
import pkg from "@prisma/client";
const { PrismaClient } = pkg;
import { PrismaPg } from "@prisma/adapter-pg";
import { config } from "../config/index.js";

// Prisma 7 requires an explicit driver adapter (no more implicit
// env-var URL reading at construction time). Reads from config, not
// process.env.DATABASE_URL directly, so a missing/malformed URL is
// caught by config/index.ts's startup validation instead of surfacing
// here as an opaque connection error on the first query.
const adapter = new PrismaPg({ connectionString: config.databaseUrl });
// Exported so health.service.ts can reuse this exact pool for its
// readiness ping instead of opening a second connection just to ask
// "is Postgres up".
export const prisma = new PrismaClient({ adapter });

export class UserRepository {
  async findByEmail(email: string) {
    return prisma.user.findUnique({
      where: {
        email,
      },
    });
  }

  async findById(id: string) {
    return prisma.user.findUnique({
      where: {
        id,
      },
    });
  }

  async create(data: {
    email: string;
    passwordHash: string;
    firstName: string;
    lastName: string;
  }) {
    return prisma.user.create({
      data,
    });
  }
}
