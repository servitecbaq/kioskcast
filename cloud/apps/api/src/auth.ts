import { createHash, randomBytes } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '@kioskcast/db';
import { env } from './env.ts';

export const SESSION_COOKIE = 'kc_session';

/** Lo que la API sabe de quien llama. `org` viaja junto a `user` para no volver a consultarla. */
export interface Session {
  user: { id: string; email: string; name: string; role: string };
  org: { id: string; name: string; slug: string; plan: string };
}

declare module 'fastify' {
  interface FastifyRequest {
    session: Session | null;
  }
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

export async function startSession(reply: FastifyReply, userId: string, orgId: string): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + env.sessionDays * 86_400_000);

  // En la fila solo vive el hash: quien lea la base no puede reutilizar la cookie de nadie.
  await prisma.session.create({ data: { id: sha256(token), userId, orgId, expiresAt } });

  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: env.secureCookie,
    expires: expiresAt,
  });
}

export async function endSession(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = request.cookies[SESSION_COOKIE];
  if (token) await prisma.session.deleteMany({ where: { id: sha256(token) } });
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

/** Se ejecuta en `onRequest` para cada petición: o hay sesión válida, o `session` queda en null. */
export async function resolveSession(request: FastifyRequest): Promise<Session | null> {
  const token = request.cookies[SESSION_COOKIE];
  if (!token) return null;

  const row = await prisma.session.findUnique({
    where: { id: sha256(token) },
    select: {
      id: true,
      expiresAt: true,
      user: { select: { id: true, email: true, name: true, role: true } },
      org: { select: { id: true, name: true, slug: true, plan: true } },
    },
  });
  if (!row) return null;

  if (row.expiresAt.getTime() <= Date.now()) {
    await prisma.session.deleteMany({ where: { id: row.id } });
    return null;
  }

  return {
    user: { id: row.user.id, email: row.user.email, name: row.user.name, role: row.user.role },
    org: row.org,
  };
}

export async function requireSession(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!request.session) await reply.code(401).send({ error: 'inicia sesión para continuar' });
}

/** Quien puede cambiar contenido. OPERATOR maneja pantallas pero no las crea; VIEWER solo mira. */
const WRITERS = new Set(['OWNER', 'ADMIN', 'EDITOR']);

export function canWrite(session: Session): boolean {
  return WRITERS.has(session.user.role);
}
