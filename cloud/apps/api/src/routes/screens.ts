import type { FastifyInstance } from 'fastify';
import { prisma } from '@kioskcast/db';
import { commandSchema, firstIssue } from '@kioskcast/shared';
import { canWrite, requireSession } from '../auth.ts';
import { dispatch } from '../edge.ts';
import { ONLINE_MS, listScreens } from '../live.ts';

/** Lo que la consola espera el acuse del hub antes de darlo por perdido. */
const ACK_MS = 15_000;

export default async function screenRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireSession);

  app.get('/api/screens', async (request) => {
    // El filtro por organización no es decorativo: es lo único que separa un cliente de otro.
    return { screens: await listScreens(request.session!.org.id) };
  });

  /**
   * Un comando va dirigido a una pantalla, no a un grupo: la consola ya sabe qué TV es. El hub lo
   * traduce a su id interno y nos devuelve si el televisor lo aceptó.
   */
  app.post<{ Params: { id: string } }>('/api/screens/:id/command', async (request, reply) => {
    const session = request.session!;
    if (!canWrite(session)) return reply.code(403).send({ error: 'tu rol no puede mandar comandos' });

    const parsed = commandSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: firstIssue(parsed.error) });

    const screen = await prisma.screen.findFirst({
      where: { id: request.params.id, orgId: session.org.id },
      select: { hubScreenId: true, hub: { select: { id: true, lastSeenAt: true } } },
    });
    if (!screen) return reply.code(404).send({ error: 'esa pantalla no existe' });
    if (!screen.hub || !screen.hubScreenId) {
      return reply.code(409).send({ error: 'esa pantalla todavía no está enganchada a un hub' });
    }
    const seen = screen.hub.lastSeenAt;
    if (!seen || Date.now() - seen.getTime() >= ONLINE_MS) {
      return reply.code(409).send({ error: 'el hub de esa pantalla no está conectado' });
    }

    const { result } = dispatch(screen.hub.id, screen.hubScreenId, parsed.data.action, ACK_MS);
    const ack = await result;
    if (!ack.ok) return reply.code(504).send({ error: ack.error ?? 'el hub no acusó el comando' });
    return { ok: true };
  });
}
