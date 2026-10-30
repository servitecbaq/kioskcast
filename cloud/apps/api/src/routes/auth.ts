import type { FastifyInstance } from 'fastify';
import { prisma } from '@kioskcast/db';
import { firstIssue, loginSchema, signupSchema } from '@kioskcast/shared';
import { endSession, requireSession, startSession } from '../auth.ts';
import { DECOY_HASH, hashPassword, verifyPassword } from '../passwords.ts';

const slugify = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 34) || 'org';

async function freeSlug(name: string): Promise<string> {
  const base = slugify(name);
  for (let n = 1; n < 100; n += 1) {
    const slug = n === 1 ? base : `${base}-${n}`;
    const taken = await prisma.organization.findUnique({ where: { slug }, select: { id: true } });
    if (!taken) return slug;
  }
  return `${base}-${Date.now().toString(36)}`;
}

export default async function authRoutes(app: FastifyInstance): Promise<void> {
  /** Alta: una cuenta nueva abre su propia organización y entra directo. Sin correo de por medio. */
  app.post('/api/auth/signup', async (request, reply) => {
    const parsed = signupSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: firstIssue(parsed.error) });
    const { orgName, name, email, password } = parsed.data;

    const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (existing) {
      return reply.code(409).send({ error: 'ese correo ya tiene una cuenta; inicia sesión' });
    }

    const user = await prisma.user.create({
      data: {
        email,
        name,
        role: 'OWNER',
        passHash: hashPassword(password),
        org: { create: { name: orgName, slug: await freeSlug(orgName) } },
      },
      select: { id: true, orgId: true, email: true, name: true, role: true, org: { select: { name: true, slug: true, plan: true } } },
    });

    await startSession(reply, user.id, user.orgId);
    return reply.code(201).send({
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
      org: { id: user.orgId, ...user.org },
    });
  });

  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: firstIssue(parsed.error) });
    const { email, password } = parsed.data;

    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, orgId: true, passHash: true },
    });

    // Mismo hash de relleno y mismo mensaje en los dos caminos: no se filtra qué correos existen.
    const ok = verifyPassword(password, user?.passHash ?? DECOY_HASH);
    if (!user || !ok) return reply.code(401).send({ error: 'correo o contraseña incorrectos' });

    await startSession(reply, user.id, user.orgId);
    return reply.send({ ok: true });
  });

  app.post('/api/auth/logout', async (request, reply) => {
    await endSession(request, reply);
    return reply.send({ ok: true });
  });

  app.get('/api/auth/me', { preHandler: requireSession }, async (request) => request.session);
}
