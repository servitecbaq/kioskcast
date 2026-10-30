import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import { env } from './env.ts';
import { resolveSession } from './auth.ts';
import authRoutes from './routes/auth.ts';
import edgeRoutes from './routes/edge.ts';
import eventRoutes from './routes/events.ts';
import hubRoutes from './routes/hubs.ts';
import screenRoutes from './routes/screens.ts';

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: process.env.NODE_ENV !== 'test' && { level: process.env.LOG_LEVEL ?? 'info' },
    trustProxy: true,
  });

  await app.register(cookie);
  // `credentials` con origen explícito: la cookie de sesión no viaja a cualquier sitio.
  await app.register(cors, { origin: env.webOrigins, credentials: true });

  app.decorateRequest('session', null);
  app.addHook('onRequest', async (request) => {
    request.session = await resolveSession(request);
  });

  app.get('/api/health', async () => ({ ok: true }));

  await app.register(authRoutes);
  await app.register(hubRoutes);
  await app.register(screenRoutes);
  await app.register(eventRoutes);
  await app.register(edgeRoutes);

  return app;
}
