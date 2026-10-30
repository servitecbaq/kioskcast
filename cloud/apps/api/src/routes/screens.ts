import type { FastifyInstance } from 'fastify';
import { Prisma, prisma } from '@kioskcast/db';
import { createScreenSchema, firstIssue } from '@kioskcast/shared';
import { canWrite, requireSession } from '../auth.ts';

const screenFields = {
  id: true,
  name: true,
  pairingCode: true,
  groupId: true,
  lastSeenAt: true,
  createdAt: true,
} satisfies Prisma.ScreenSelect;

export default async function screenRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireSession);

  app.get('/api/screens', async (request) => {
    // El filtro por organización no es decorativo: es lo único que separa un cliente de otro.
    const screens = await prisma.screen.findMany({
      where: { orgId: request.session!.org.id },
      select: screenFields,
      orderBy: { name: 'asc' },
    });
    return { screens };
  });

  app.post('/api/screens', async (request, reply) => {
    const session = request.session!;
    if (!canWrite(session)) {
      return reply.code(403).send({ error: 'tu rol no puede crear pantallas' });
    }

    const parsed = createScreenSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: firstIssue(parsed.error) });

    try {
      const screen = await prisma.screen.create({
        data: { orgId: session.org.id, name: parsed.data.name, groupId: parsed.data.groupId ?? null },
        select: screenFields,
      });
      return reply.code(201).send({ screen });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return reply.code(409).send({ error: 'ya tienes una pantalla con ese nombre' });
      }
      throw error;
    }
  });
}
