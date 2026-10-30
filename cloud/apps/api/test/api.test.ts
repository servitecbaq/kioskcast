import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { prisma } from '@kioskcast/db';
import { reset as resetBroker } from '../src/edge.ts';
import { resetLive } from '../src/live.ts';
import { buildApp } from '../src/server.ts';

// Sin el logger por petición: la salida de las pruebas tiene que leerse como una lista de casos.
process.env.NODE_ENV = 'test';

let app: FastifyInstance;
let base = '';

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const mail = (): string => `dueno-${Math.random().toString(36).slice(2, 10)}@tienda.test`;
const PASSWORD = 'caballo-correcto-9';

interface Account {
  cookie: { kc_session: string };
  token: string;
  email: string;
  orgId: string;
}

interface HubCredentials {
  id: string;
  token: string;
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

async function createHub(account: Account, name = 'Hub Centro'): Promise<HubCredentials> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/hubs',
    cookies: account.cookie,
    payload: { name },
  });
  assert.equal(res.statusCode, 201, res.body);
  const body = res.json() as { hub: { id: string }; token: string };
  return { id: body.hub.id, token: body.token };
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** Un TV como lo cuenta el hub: lo mínimo y lo que se pinta en la consola. */
const tv = (id = 'tv-1', name = 'TV salón', extra: Record<string, unknown> = {}) => ({
  id,
  name,
  online: true,
  model: 'TCL C06',
  ip: '192.168.40.12',
  watch: true,
  apps: ['YouTube'],
  ...extra,
});

function pushState(token: string, screens: unknown[]) {
  return app.inject({
    method: 'POST',
    url: '/api/edge/state',
    headers: bearer(token),
    payload: { screens },
  });
}

async function listScreens(account: Account) {
  const res = await app.inject({ method: 'GET', url: '/api/screens', cookies: account.cookie });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().screens as {
    id: string;
    name: string;
    online: boolean;
    mode: string | null;
    lastSeenAt: string | null;
    hub: { id: string; name: string; online: boolean } | null;
    model: string | null;
    ip: string | null;
    loop: { count: number; dwell: number } | null;
    apps: string[] | null;
  }[];
}

before(async () => {
  app = await buildApp();
  // Base de pruebas dedicada: se vacía entera, nunca la de desarrollo.
  assert.match(process.env.DATABASE_URL ?? '', /_test/);
  await prisma.$executeRawUnsafe(
    'TRUNCATE "Session", "Screen", "ScreenGroup", "Hub", "User", "Organization" CASCADE',
  );
  // El SSE no se puede probar con `inject`: necesita una conexión que no termine.
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

after(async () => {
  resetBroker();
  resetLive();
  await app.close();
  await prisma.$disconnect();
});

/* ------------------------------------------------------------------------------------------ */
/* Cuentas y sesiones (M0)                                                                      */
/* ------------------------------------------------------------------------------------------ */

test('responde el estado sin sesión', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/health' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true });
});

test('el alta crea la organización, abre sesión y la cookie es httpOnly', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: { orgName: 'Tienda Norte', name: 'Ana', email: mail(), password: PASSWORD },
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

/* ------------------------------------------------------------------------------------------ */
/* Hubs: alta y token                                                                           */
/* ------------------------------------------------------------------------------------------ */

test('sin sesión no se ven pantallas ni se añaden hubs', async () => {
  assert.equal((await app.inject({ method: 'GET', url: '/api/screens' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/api/hubs' })).statusCode, 401);
  const create = await app.inject({ method: 'POST', url: '/api/hubs', payload: { name: 'Centro' } });
  assert.equal(create.statusCode, 401);
});

test('el alta de un hub devuelve el token una vez y en la base solo queda su hash', async () => {
  const account = await signup();
  const hub = await createHub(account, 'Hub Norte');

  assert.match(hub.token, /^kc_hub_/);
  assert.equal(await prisma.hub.count({ where: { tokenHash: hub.token } }), 0);
  assert.equal(await prisma.hub.count({ where: { tokenHash: sha256(hub.token) } }), 1);

  const list = await app.inject({ method: 'GET', url: '/api/hubs', cookies: account.cookie });
  assert.equal(list.statusCode, 200);
  const [row] = list.json().hubs as { id: string; name: string; online: boolean; screens: number; token?: string }[];
  assert.ok(row);
  assert.equal(row.id, hub.id);
  assert.equal(row.name, 'Hub Norte');
  assert.equal(row.online, false);
  assert.equal(row.screens, 0);
  assert.equal(row.token, undefined);
});

test('un hub sin nombre se rechaza antes de llegar a la base', async () => {
  const account = await signup();
  const res = await app.inject({
    method: 'POST',
    url: '/api/hubs',
    cookies: account.cookie,
    payload: { name: '  ' },
  });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /nombre/);
});

test('un rol de solo lectura no puede añadir hubs ni mandar comandos', async () => {
  const account = await signup();
  await prisma.user.updateMany({ where: { orgId: account.orgId }, data: { role: 'VIEWER' } });

  const res = await app.inject({
    method: 'POST',
    url: '/api/hubs',
    cookies: account.cookie,
    payload: { name: 'Prohibido' },
  });
  assert.equal(res.statusCode, 403);
  assert.equal(await prisma.hub.count({ where: { orgId: account.orgId } }), 0);

  const command = await app.inject({
    method: 'POST',
    url: '/api/screens/cualquiera/command',
    cookies: account.cookie,
    payload: { action: 'pause' },
  });
  assert.equal(command.statusCode, 403);
});

/* ------------------------------------------------------------------------------------------ */
/* API de borde: estado                                                                         */
/* ------------------------------------------------------------------------------------------ */

test('la API de borde exige el token del hub', async () => {
  const none = await app.inject({ method: 'POST', url: '/api/edge/state', payload: { screens: [] } });
  assert.equal(none.statusCode, 401);

  const wrong = await app.inject({
    method: 'POST',
    url: '/api/edge/state',
    headers: bearer('kc_hub_inventado'),
    payload: { screens: [] },
  });
  assert.equal(wrong.statusCode, 401);

  const poll = await app.inject({ method: 'GET', url: '/api/edge/commands' });
  assert.equal(poll.statusCode, 401);
});

test('el estado del hub crea las pantallas con su modo y su última foto', async () => {
  const account = await signup();
  const hub = await createHub(account);

  const pushed = await pushState(hub.token, [
    tv('tv-1', 'TV salón', { loop: { count: 3, dwell: 8 }, mode: 'loop' }),
    tv('tv-2', 'TV escaparate', { online: false }),
  ]);
  assert.equal(pushed.statusCode, 200, pushed.body);

  const screens = await listScreens(account);
  assert.equal(screens.length, 2);

  const salon = screens.find((s) => s.name === 'TV salón')!;
  assert.equal(salon.online, true);
  assert.equal(salon.mode, 'loop');
  assert.deepEqual(salon.loop, { count: 3, dwell: 8 });
  assert.equal(salon.model, 'TCL C06');
  assert.equal(salon.ip, '192.168.40.12');
  assert.deepEqual(salon.apps, ['YouTube']);
  assert.equal(salon.hub?.id, hub.id);
  assert.equal(salon.hub?.online, true);

  const escaparate = screens.find((s) => s.name === 'TV escaparate')!;
  assert.equal(escaparate.online, false);
  assert.equal(escaparate.lastSeenAt, null);
});

test('el mismo TV reportado dos veces se actualiza, no se duplica', async () => {
  const account = await signup();
  const hub = await createHub(account);

  await pushState(hub.token, [tv('tv-1', 'TV salón')]);
  const first = await listScreens(account);
  assert.equal(first.length, 1);

  await pushState(hub.token, [tv('tv-1', 'TV salón', { mode: 'loop', loop: { count: 2, dwell: 5 } })]);
  const second = await listScreens(account);
  assert.equal(second.length, 1);
  assert.ok(first[0] && second[0]);
  assert.equal(second[0].id, first[0].id);
  assert.equal(second[0].mode, 'loop');
  assert.deepEqual(second[0].loop, { count: 2, dwell: 5 });
});

test('dos TVs con el nombre de fábrica reciben nombres distintos', async () => {
  const account = await signup();
  const hub = await createHub(account);

  await pushState(hub.token, [tv('tv-1', 'Android TV'), tv('tv-2', 'Android TV')]);
  const names = (await listScreens(account)).map((s) => s.name).sort();
  assert.deepEqual(names, ['Android TV', 'Android TV (2)']);
});

test('cada organización solo ve las pantallas de sus hubs', async () => {
  const a = await signup({ orgName: 'Sucursal A' });
  const b = await signup({ orgName: 'Sucursal B' });
  const hubA = await createHub(a, 'Hub A');

  await pushState(hubA.token, [tv('tv-1', 'TV A')]);

  assert.equal((await listScreens(a)).length, 1);
  assert.equal((await listScreens(b)).length, 0);

  const screensA = await listScreens(a);
  assert.ok(screensA[0]);
  const robo = await app.inject({
    method: 'POST',
    url: `/api/screens/${screensA[0].id}/command`,
    cookies: b.cookie,
    payload: { action: 'pause' },
  });
  assert.equal(robo.statusCode, 404);
});

/* ------------------------------------------------------------------------------------------ */
/* Comandos: consola → nube → hub                                                              */
/* ------------------------------------------------------------------------------------------ */

test('un comando de la consola llega al hub y su acuse vuelve a la consola', async () => {
  const account = await signup();
  const hub = await createHub(account);
  await pushState(hub.token, [tv('tv-9', 'TV caja')]);
  const [screen] = await listScreens(account);
  assert.ok(screen, 'la pantalla tiene que aparecer tras el empujón');

  // La consulta larga queda abierta antes de que la consola mande nada.
  const polling = app.inject({
    method: 'GET',
    url: '/api/edge/commands?wait=10',
    headers: bearer(hub.token),
  });
  await new Promise((resolve) => setTimeout(resolve, 25));

  const pending = app.inject({
    method: 'POST',
    url: `/api/screens/${screen.id}/command`,
    cookies: account.cookie,
    payload: { action: 'pause' },
  });

  const polled = await polling;
  assert.equal(polled.statusCode, 200, polled.body);
  const command = polled.json().command as { id: string; screenId: string; action: string };
  assert.equal(command.action, 'pause');
  assert.equal(command.screenId, 'tv-9', 'al hub le llega su id interno, no el de la nube');

  const ack = await app.inject({
    method: 'POST',
    url: '/api/edge/ack',
    headers: bearer(hub.token),
    payload: { id: command.id, ok: true },
  });
  assert.equal(ack.statusCode, 200, ack.body);

  const done = await pending;
  assert.equal(done.statusCode, 200, done.body);
  assert.deepEqual(done.json(), { ok: true });
});

test('un comando que el hub no puede aplicar se devuelve como error al navegador', async () => {
  const account = await signup();
  const hub = await createHub(account);
  await pushState(hub.token, [tv('tv-1')]);
  const [screen] = await listScreens(account);
  assert.ok(screen, 'la pantalla tiene que aparecer tras el empujón');

  const polling = app.inject({
    method: 'GET',
    url: '/api/edge/commands?wait=10',
    headers: bearer(hub.token),
  });
  await new Promise((resolve) => setTimeout(resolve, 25));

  const pending = app.inject({
    method: 'POST',
    url: `/api/screens/${screen.id}/command`,
    cookies: account.cookie,
    payload: { action: 'stop' },
  });

  const command = (await polling).json().command as { id: string };
  await app.inject({
    method: 'POST',
    url: '/api/edge/ack',
    headers: bearer(hub.token),
    payload: { id: command.id, ok: false, error: 'ese TV ya no está registrado en el hub' },
  });

  const done = await pending;
  assert.equal(done.statusCode, 504);
  assert.match(done.json().error, /ya no está registrado/);
});

test('sin hub conectado no se manda nada', async () => {
  const account = await signup();
  const hub = await createHub(account);
  await pushState(hub.token, [tv('tv-1')]);
  const [screen] = await listScreens(account);
  assert.ok(screen, 'la pantalla tiene que aparecer tras el empujón');

  await prisma.hub.update({ where: { id: hub.id }, data: { lastSeenAt: new Date(Date.now() - 5 * 60_000) } });

  const res = await app.inject({
    method: 'POST',
    url: `/api/screens/${screen.id}/command`,
    cookies: account.cookie,
    payload: { action: 'pause' },
  });
  assert.equal(res.statusCode, 409);
  assert.match(res.json().error, /no está conectado/);
});

test('un comando desconocido se rechaza con un mensaje legible', async () => {
  const account = await signup();
  const hub = await createHub(account);
  await pushState(hub.token, [tv('tv-1')]);
  const [screen] = await listScreens(account);
  assert.ok(screen, 'la pantalla tiene que aparecer tras el empujón');

  const res = await app.inject({
    method: 'POST',
    url: `/api/screens/${screen.id}/command`,
    cookies: account.cookie,
    payload: { action: 'formatear' },
  });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /comando/);
});

test('un acuse de un comando que ya no espera se rechaza', async () => {
  const account = await signup();
  const hub = await createHub(account);
  const res = await app.inject({
    method: 'POST',
    url: '/api/edge/ack',
    headers: bearer(hub.token),
    payload: { id: 'cmd_inexistente', ok: true },
  });
  assert.equal(res.statusCode, 404);
});

test('sin comandos en cola la consulta larga vuelve vacía', async () => {
  const account = await signup();
  const hub = await createHub(account);
  await pushState(hub.token, [tv('tv-1')]);

  const res = await app.inject({
    method: 'GET',
    url: '/api/edge/commands?wait=1',
    headers: bearer(hub.token),
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { command: null });
});

/* ------------------------------------------------------------------------------------------ */
/* Consola en vivo (SSE)                                                                        */
/* ------------------------------------------------------------------------------------------ */

test('la consola recibe por SSE lo que el hub empuja', async () => {
  const account = await signup();
  const hub = await createHub(account);

  const abort = new AbortController();
  const guard = setTimeout(() => abort.abort(), 5_000);
  const res = await fetch(`${base}/api/events`, {
    headers: { cookie: `kc_session=${account.token}` },
    signal: abort.signal,
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);

  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const first = decoder.decode((await reader.read()).value);
  assert.match(first, /^event: screens/m);
  assert.match(first, /data: \[\]/);

  await pushState(hub.token, [tv('tv-sse', 'TV del evento')]);

  let text = '';
  for (let i = 0; i < 20 && !text.includes('TV del evento'); i += 1) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += decoder.decode(chunk.value);
  }
  assert.match(text, /TV del evento/);

  clearTimeout(guard);
  abort.abort();
});

test('el canal de eventos pide sesión', async () => {
  const res = await fetch(`${base}/api/events`);
  assert.equal(res.status, 401);
});
