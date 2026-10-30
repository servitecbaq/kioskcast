import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { prisma } from '@kioskcast/db';
import { buildApp } from '../src/server.ts';

// Sin el logger por petición: la salida de las pruebas tiene que leerse como una lista de casos.
process.env.NODE_ENV = 'test';

let app: FastifyInstance;

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const mail = (): string => `dueno-${Math.random().toString(36).slice(2, 10)}@tienda.test`;
const PASSWORD = 'caballo-correcto-9';

interface Account {
  cookie: { kc_session: string };
  token: string;
  email: string;
  orgId: string;
}

async function signup(overrides: { orgName?: string; email?: string } = {}): Promise<Account> {
  const email = overrides.email ?? mail();
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: { orgName: overrides.orgName ?? 'Tienda Centro', name: 'Ana', email, password: PASSWORD },
  });
  assert.equal(res.statusCode, 201, res.body);
  const token = res.cookies[0]?.value;
  assert.ok(token, 'el alta tiene que dejar sesión abierta');
  return {
    cookie: { kc_session: token },
    token,
    email,
    orgId: res.json().org.id as string,
  };
}

before(async () => {
  app = await buildApp();
  // Base de pruebas dedicada: se vacía entera, nunca la de desarrollo.
  assert.match(process.env.DATABASE_URL ?? '', /_test/);
  await prisma.$executeRawUnsafe(
    'TRUNCATE "Session", "Screen", "ScreenGroup", "Hub", "User", "Organization" CASCADE',
  );
});

after(async () => {
  await app.close();
  await prisma.$disconnect();
});

test('responde el estado sin sesión', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/health' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true });
});

test('el alta crea la organización, abre sesión y la cookie es httpOnly', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: {
      orgName: 'Tienda Norte',
      name: 'Ana',
      email: mail(),
      password: PASSWORD,
    },
  });
  assert.equal(res.statusCode, 201, res.body);

  const body = res.json() as {
    user: { role: string; email: string };
    org: { name: string; slug: string; plan: string };
  };
  assert.equal(body.user.role, 'OWNER');
  assert.equal(body.org.name, 'Tienda Norte');
  assert.equal(body.org.slug, 'tienda-norte');
  assert.equal(body.org.plan, 'free');

  const cookie = res.cookies[0];
  assert.ok(cookie);
  assert.equal(cookie.httpOnly, true);
  assert.equal(String(cookie.sameSite).toLowerCase(), 'lax');

  const me = await app.inject({ method: 'GET', url: '/api/auth/me', cookies: { kc_session: cookie.value } });
  assert.equal(me.statusCode, 200);
  assert.equal((me.json() as { org: { name: string } }).org.name, 'Tienda Norte');

  // En la base queda el hash del token, no el token.
  assert.equal(await prisma.session.findUnique({ where: { id: cookie.value } }), null);
  assert.equal(await prisma.session.count({ where: { id: sha256(cookie.value) } }), 1);
});

test('el mismo nombre de organización recibe otro slug', async () => {
  await signup({ orgName: 'Tienda Sur' });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: { orgName: 'Tienda Sur', name: 'Luis', email: mail(), password: PASSWORD },
  });
  assert.equal(res.statusCode, 201, res.body);
  assert.equal(res.json().org.slug, 'tienda-sur-2');
});

test('un correo repetido no abre segunda cuenta', async () => {
  const email = mail();
  await signup({ email });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: { orgName: 'Otra', name: 'Eva', email, password: PASSWORD },
  });
  assert.equal(res.statusCode, 409);
  assert.match(res.json().error, /ya tiene una cuenta/);
});

test('la contraseña corta se rechaza con un mensaje legible', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: { orgName: 'Corta', name: 'Eva', email: mail(), password: 'corta' },
  });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /ocho caracteres/);
});

test('el login falla igual con contraseña mala que con correo desconocido', async () => {
  const account = await signup();

  const mala = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: account.email, password: 'otra-contraseña-larga' },
  });
  const fantasma = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'nadie@tienda.test', password: PASSWORD },
  });

  for (const res of [mala, fantasma]) {
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'correo o contraseña incorrectos');
    assert.equal(res.cookies.length, 0);
  }
});

test('el login correcto abre una sesión nueva', async () => {
  const account = await signup();
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: account.email, password: PASSWORD },
  });
  assert.equal(res.statusCode, 200);
  assert.ok(res.cookies[0]?.value);
  assert.notEqual(res.cookies[0].value, account.token);
});

test('cerrar sesión invalida la cookie en el servidor', async () => {
  const account = await signup();
  const out = await app.inject({ method: 'POST', url: '/api/auth/logout', cookies: account.cookie });
  assert.equal(out.statusCode, 200);

  const me = await app.inject({ method: 'GET', url: '/api/auth/me', cookies: account.cookie });
  assert.equal(me.statusCode, 401);
});

test('sin sesión no se ven ni se crean pantallas', async () => {
  const list = await app.inject({ method: 'GET', url: '/api/screens' });
  assert.equal(list.statusCode, 401);

  const create = await app.inject({ method: 'POST', url: '/api/screens', payload: { name: 'Ventana' } });
  assert.equal(create.statusCode, 401);
});

test('una cuenta nueva arranca con la lista de pantallas vacía', async () => {
  const account = await signup();
  const res = await app.inject({ method: 'GET', url: '/api/screens', cookies: account.cookie });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { screens: [] });
});

test('crear pantalla la guarda en la organización de la sesión', async () => {
  const account = await signup();
  const res = await app.inject({
    method: 'POST',
    url: '/api/screens',
    cookies: account.cookie,
    payload: { name: 'Entrada' },
  });
  assert.equal(res.statusCode, 201, res.body);
  const created = res.json().screen as { id: string; name: string };
  assert.equal(created.name, 'Entrada');

  const list = await app.inject({ method: 'GET', url: '/api/screens', cookies: account.cookie });
  assert.equal((list.json().screens as unknown[]).length, 1);
  assert.equal(await prisma.screen.count({ where: { orgId: account.orgId } }), 1);
});

test('dos pantallas no pueden llamarse igual dentro de la organización', async () => {
  const account = await signup();
  const first = await app.inject({
    method: 'POST',
    url: '/api/screens',
    cookies: account.cookie,
    payload: { name: 'Caja' },
  });
  assert.equal(first.statusCode, 201);

  const dup = await app.inject({
    method: 'POST',
    url: '/api/screens',
    cookies: account.cookie,
    payload: { name: 'Caja' },
  });
  assert.equal(dup.statusCode, 409);
  assert.match(dup.json().error, /ese nombre/);
});

test('cada organización solo ve sus pantallas, aunque se llamen igual', async () => {
  const a = await signup({ orgName: 'Sucursal A' });
  const b = await signup({ orgName: 'Sucursal B' });

  for (const account of [a, b]) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/screens',
      cookies: account.cookie,
      payload: { name: 'Mostrador' },
    });
    assert.equal(res.statusCode, 201, res.body);
  }

  const deA = await app.inject({ method: 'GET', url: '/api/screens', cookies: a.cookie });
  const deB = await app.inject({ method: 'GET', url: '/api/screens', cookies: b.cookie });
  const idsA = (deA.json().screens as { id: string }[]).map((s) => s.id);
  const idsB = (deB.json().screens as { id: string }[]).map((s) => s.id);

  assert.equal(idsA.length, 1);
  assert.equal(idsB.length, 1);
  assert.notEqual(idsA[0], idsB[0]);
});

test('un rol de solo lectura no puede crear pantallas', async () => {
  const account = await signup();
  await prisma.user.updateMany({ where: { orgId: account.orgId }, data: { role: 'VIEWER' } });

  const res = await app.inject({
    method: 'POST',
    url: '/api/screens',
    cookies: account.cookie,
    payload: { name: 'Prohibida' },
  });
  assert.equal(res.statusCode, 403);
  assert.equal(await prisma.screen.count({ where: { orgId: account.orgId } }), 0);
});

test('el nombre vacío se rechaza antes de llegar a la base', async () => {
  const account = await signup();
  const res = await app.inject({
    method: 'POST',
    url: '/api/screens',
    cookies: account.cookie,
    payload: { name: '   ' },
  });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /necesita nombre/);
});
