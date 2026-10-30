import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma } from '@kioskcast/db';
import { createHubSchema, firstIssue } from '@kioskcast/shared';
import { canWrite, requireSession } from '../auth.ts';
import { hubViews } from '../live.ts';

/** Un token por hub. En la base solo queda su sha256: quien lea la tabla no puede hacerse pasar por él. */
export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
export const mintHubToken = (): string => `kc_hub_${randomBytes(32).toString('base64url')}`;

const hubFields = {
  id: true,
  name: true,
  lastSeenAt: true,
  createdAt: true,
  _count: { select: { screens: true } },
} as const;

export default async function hubRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireSession);

  app.get('/api/hubs', async (request) => {
    const rows = await prisma.hub.findMany({
      where: { orgId: request.session!.org.id },
      select: hubFields,
      orderBy: { createdAt: 'asc' },
    });
    return { hubs: hubViews(rows) };
  });

  /** El token se devuelve una sola vez: no hay forma de leerlo después, solo de regenerarlo. */
  app.post('/api/hubs', async (request, reply) => {
    const session = request.session!;
    if (!canWrite(session)) return reply.code(403).send({ error: 'tu rol no puede añadir hubs' });

    const parsed = createHubSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: firstIssue(parsed.error) });

    const token = mintHubToken();
    const row = await prisma.hub.create({
      data: { orgId: session.org.id, name: parsed.data.name, tokenHash: sha256(token) },
      select: hubFields,
    });
    return reply.code(201).send({ hub: hubViews([row])[0], token });
  });

  /** Si el token se perdió (o se filtró), se cambia por otro sin perder las pantallas del hub. */
  app.post<{ Params: { id: string } }>('/api/hubs/:id/token', async (request, reply) => {
    const session = request.session!;
    if (!canWrite(session)) return reply.code(403).send({ error: 'tu rol no puede cambiar el token' });

    const token = mintHubToken();
    const { count } = await prisma.hub.updateMany({
      where: { id: request.params.id, orgId: session.org.id },
      data: { tokenHash: sha256(token) },
    });
    if (count === 0) return reply.code(404).send({ error: 'ese hub no existe' });

    const row = await prisma.hub.findUnique({ where: { id: request.params.id }, select: hubFields });
    return { hub: hubViews([row!])[0], token };
  });
}
