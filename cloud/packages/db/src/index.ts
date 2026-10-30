import { PrismaClient } from '../generated/client/index.js';

export * from '../generated/client/index.js';

/**
 * Un solo cliente por proceso. En desarrollo `node --watch` recarga el módulo y sin esto cada
 * recarga abriría un pool nuevo contra Postgres.
 */
const cache = globalThis as unknown as { __kioskcastPrisma?: PrismaClient };

export const prisma = cache.__kioskcastPrisma ?? new PrismaClient();
if (process.env.NODE_ENV !== 'production') cache.__kioskcastPrisma = prisma;
