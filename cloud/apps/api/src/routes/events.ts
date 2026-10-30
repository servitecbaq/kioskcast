import type { FastifyInstance } from 'fastify';
import { listScreens, subscribe } from '../live.ts';

/**
 * Canal de la consola: Server-Sent Events. Solo va del servidor al navegador (el navegador ya tiene
 * HTTP para mandar), atraviesa proxies sin trucos y el navegador lo reconecta solo.
 */
export default async function eventRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/events', async (request, reply) => {
    const session = request.session;
    if (!session) return reply.code(401).send({ error: 'inicia sesión para continuar' });
    const orgId = session.org.id;

    reply.hijack();
    // `hijack` se lleva la respuesta en crudo: los encabezados que puso el plugin de CORS viven en
    // `reply` y hay que pasarlos a mano o el navegador rechaza el canal por origen.
    const inherited: Record<string, string> = {};
    for (const [key, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) inherited[key] = Array.isArray(value) ? value.join(', ') : String(value);
    }
    reply.raw.writeHead(200, {
      ...inherited,
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });

    const send = (event: string, data: unknown): void => {
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    send('screens', await listScreens(orgId));
    const unsubscribe = subscribe(orgId, send);
    // Sin tráfico, un proxy puede cerrar la conexión en silencio; el comentario la mantiene viva.
    const ping = setInterval(() => reply.raw.write(': latido\n\n'), 20_000);

    request.raw.on('close', () => {
      clearInterval(ping);
      unsubscribe();
    });
  });
}
