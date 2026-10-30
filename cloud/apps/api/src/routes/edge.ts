import type { FastifyInstance, FastifyRequest } from 'fastify';
import { prisma } from '@kioskcast/db';
import { edgeAckSchema, edgeStateSchema, firstIssue } from '@kioskcast/shared';
import { acknowledge, poll } from '../edge.ts';
import { broadcastScreens } from '../live.ts';
import { sha256 } from './hubs.ts';

/**
 * API de borde: la única puerta que usa el hub. Se autentica con su token en `Authorization`, nunca
 * con la cookie del portal. El transporte es HTTP de consulta larga —el mismo patrón que ya usa el TV
 * contra el hub— para no añadir dependencias ni exigir Node más nuevo al PC de la tienda.
 */

declare module 'fastify' {
  interface FastifyRequest {
    hub: { id: string; orgId: string } | null;
  }
}

async function authenticate(request: FastifyRequest): Promise<{ id: string; orgId: string } | null> {
  const header = request.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  return prisma.hub.findUnique({
    where: { tokenHash: sha256(token) },
    select: { id: true, orgId: true },
  });
}

/** Un nombre libre dentro de la organización, con un sufijo estable si el TV repite el de fábrica. */
function freeName(base: string, taken: Set<string>): string {
  const clean = base.trim().slice(0, 54) || 'TV';
  if (!taken.has(clean)) return clean;
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${clean} (${n})`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${clean} (${Date.now().toString(36)})`;
}

export default async function edgeRoutes(app: FastifyInstance): Promise<void> {
  app.decorateRequest('hub', null);

  app.addHook('preHandler', async (request, reply) => {
    const hub = await authenticate(request);
    if (!hub) return reply.code(401).send({ error: 'el token del hub no es válido' });
    request.hub = hub;
  });

  /**
   * El hub cuenta lo que tiene. Las pantallas se reconocen por su id de dentro del hub, así que un
   * reinicio de la nube (o del hub) no las duplica ni pierde el vínculo.
   */
  app.post('/api/edge/state', async (request, reply) => {
    const parsed = edgeStateSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: firstIssue(parsed.error) });
    const { hub } = request;

    const [known, orgScreens] = await Promise.all([
      prisma.screen.findMany({
        where: { hubId: hub!.id },
        select: { id: true, hubScreenId: true, name: true },
      }),
      prisma.screen.findMany({ where: { orgId: hub!.orgId }, select: { name: true } }),
    ]);

    const byHubScreen = new Map(known.map((s) => [s.hubScreenId, s]));
    const taken = new Set(orgScreens.map((s) => s.name));
    const now = new Date();

    for (const screen of parsed.data.screens) {
      const existing = byHubScreen.get(screen.id);
      // El nombre de un TV ya conocido no participa en la reserva: no compite consigo mismo.
      if (existing) taken.delete(existing.name);
      const name = freeName(screen.name, taken);
      taken.add(name);

      const mode = screen.mode ?? (screen.loop ? 'loop' : 'idle');
      const lastSeenAt = screen.online === false ? null : now;
      const lastState = {
        model: screen.model ?? null,
        ip: screen.ip ?? null,
        watch: screen.watch ?? null,
        loop: screen.loop ?? null,
        apps: screen.apps ?? null,
      };

      if (existing) {
        await prisma.screen.update({
          where: { id: existing.id },
          data: { name, mode, lastState, lastSeenAt },
        });
      } else {
        await prisma.screen.create({
          data: {
            orgId: hub!.orgId,
            hubId: hub!.id,
            hubScreenId: screen.id,
            name,
            mode,
            lastState,
            lastSeenAt,
          },
        });
      }
    }

    await prisma.hub.update({ where: { id: hub!.id }, data: { lastSeenAt: now } });
    await broadcastScreens(hub!.orgId);
    return { ok: true, screens: parsed.data.screens.length };
  });

  /** La consulta larga del hub: se lleva un comando en cuanto hay uno, o vuelve vacía al vencer. */
  app.get<{ Querystring: { wait?: string } }>('/api/edge/commands', async (request) => {
    const { hub } = request;
    // Este latido es el que mantiene el hub «en línea» mientras espera: llega cada `wait` segundos.
    await prisma.hub.update({ where: { id: hub!.id }, data: { lastSeenAt: new Date() } });
    const wait = Math.min(Math.max(Number(request.query.wait) || 25, 1), 50);
    const command = await poll(hub!.id, wait * 1000);
    return { command };
  });

  app.post('/api/edge/ack', async (request, reply) => {
    const parsed = edgeAckSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: firstIssue(parsed.error) });
    if (!acknowledge(parsed.data.id, parsed.data.ok, parsed.data.error)) {
      return reply.code(404).send({ error: 'ese comando ya no espera acuse' });
    }
    return { ok: true };
  });
}
