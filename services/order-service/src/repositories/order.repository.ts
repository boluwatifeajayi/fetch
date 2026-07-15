// Default import + destructure, not `import { PrismaClient } from "@prisma/client"`:
// under real ESM (this package.json has "type": "module"), Node can't
// statically detect @prisma/client's named CJS exports, and throws
// "Named export 'PrismaClient' not found" at runtime (Node 20, used in
// our Docker image — tsx and newer local Node versions mask this).
import pkg from "@prisma/client";
const { PrismaClient } = pkg;
import type { OrderStatus, Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

// Prisma 7 requires an explicit driver adapter (no more implicit
// env-var URL reading at construction time).
const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

export interface CreateOrderItemInput {
  menuItemId: string;
  nameSnapshot: string;
  priceSnapshot: Prisma.Decimal | number;
  quantity: number;
}

export class OrderRepository {
  async create(data: {
    userId: string;
    restaurantId: string;
    totalAmount: Prisma.Decimal | number;
    items: CreateOrderItemInput[];
  }) {
    return prisma.order.create({
      data: {
        userId: data.userId,
        restaurantId: data.restaurantId,
        totalAmount: data.totalAmount,
        items: {
          create: data.items,
        },
      },
      include: { items: true },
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
