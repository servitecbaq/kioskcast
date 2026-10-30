import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { Bonjour } from 'bonjour-service';
import { startCloud } from './cloud.js';

const ROOT = process.cwd();
const PORT = Number(process.env.KIOSKCAST_PORT || 8420);
const SETTINGS = path.join(ROOT, 'settings.json');
const TOKEN = process.env.KIOSKCAST_TOKEN || '';
const UI = path.join(ROOT, 'public');
const SESSION_COOKIE = 'kioskcast_session';
/** A signed link is only good for a working day; after that the portal asks again. */
const SESSION_MS = 12 * 3600 * 1000;

/** Where the media comes from. Chosen in the page and remembered across restarts. */
let mediaRoot = path.resolve(
  readSettings().media || process.env.KIOSKCAST_MEDIA || path.join(ROOT, '..', 'media'));

function readSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch (e) { return {}; }
}

function writeSettings(patch) {
  const next = { ...readSettings(), ...patch };
  fs.writeFileSync(SETTINGS, JSON.stringify(next, null, 2));
  return next;
}

/**
 * Portal credentials: settings.json only ever holds `user`, a salt and an scrypt hash — never the
 * password. `node server.js --set-password` prompts for a new one and rewrites that entry.
 */
let auth = readSettings().auth || null;
let secret = readSettings().secret;
if (!secret) secret = writeSettings({ secret: crypto.randomBytes(32).toString('hex') }).secret;

function hashPass(pass, salt) {
  return crypto.scryptSync(pass, salt, 64).toString('hex');
}

/**
 * Arranque sin credencial: el portal no puede quedarse abierto a la LAN, así que se siembra
 * `admin` / `admin` y `defaultPass` queda marcado hasta que se cambie desde dentro. La recuperación
 * sigue siendo `--set-password`, que escribe la suya y borra el marcaje.
 */
let defaultPass = false;
if (!auth) {
  const salt = crypto.randomBytes(16).toString('hex');
  auth = writeSettings({
    auth: { user: 'admin', salt, hash: hashPass('admin', salt) }, defaultPass: true,
  }).auth;
  defaultPass = true;
} else defaultPass = Boolean(readSettings().defaultPass);

function passwordMatches(pass) {
  if (!auth || typeof pass !== 'string') return false;
  const mine = Buffer.from(auth.hash, 'hex');
  const tried = crypto.scryptSync(pass, auth.salt, 64);
  return mine.length === tried.length && crypto.timingSafeEqual(mine, tried);
}

const sign = (payload) => crypto.createHmac('sha256', secret).update(payload).digest('base64url');

/** Signed links are stateless, so "Salir" has to remember the ones it retired. */
const revoked = new Set();

function sessionCookie(user) {
  const payload = Buffer.from(JSON.stringify({ u: user, e: Date.now() + SESSION_MS })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function userFromSession(header) {
  const found = /(?:^|;\s*)kioskcast_session=([^;]+)/.exec(header || '');
  if (!found) return null;
  const value = decodeURIComponent(found[1]);
  if (revoked.has(value)) return null;
  const i = value.lastIndexOf('.');
  if (i < 0) return null;
  const payload = value.slice(0, i);
  const mac = value.slice(i + 1);
  const mine = Buffer.from(sign(payload));
  const got = Buffer.from(mac);
  if (mine.length !== got.length || !crypto.timingSafeEqual(mine, got)) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return s.u === auth.user && s.e > Date.now() ? s.u : null;
  } catch (e) { return null; }
}

/** A wrong password is throttled per client, so the LAN is not a free oracle. */
const attempts = new Map();
function blocked(ip) {
  const a = attempts.get(ip);
  return a && a.count >= 5 && a.until > Date.now();
}
function noteAttempt(ip, wrong) {
  const a = attempts.get(ip) || { count: 0, until: 0 };
  if (!wrong) return attempts.delete(ip);
  a.count++;
  if (a.count >= 5) a.until = Date.now() + 5 * 60 * 1000;
  attempts.set(ip, a);
}

/**
 * The TV talks to the hub with the shared `KIOSKCAST_TOKEN`, never with a browser session: those
 * routes stay open to the kiosk and the portal gate only covers the human pages. `/img/` is open too
 * because the login screen paints one of those illustrations before anybody has a session; the static
 * handler below still confines every read to `public/`.
 */
const TV_ROUTES = new Set(['/tv/register', '/tv/poll', '/tv/next', '/media']);
const needsLogin = (p) => Boolean(auth) && !TV_ROUTES.has(p) && p !== '/login' && p !== '/logout'
  && !p.startsWith('/img/');

/**
 * `node server.js --set-password [usuario]` asks for the password in the terminal and stores only its
 * scrypt hash. The credential never reaches a command line, a log, or settings.json in clear.
 */
if (process.argv.includes('--set-password')) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const user = process.argv.slice(2).find((a) => !a.startsWith('--')) || auth?.user || 'servitecbaq';
  const pass = (await rl.question(`contraseña del portal para ${user}: `)).trim();
  rl.close();
  if (pass.length < 8) { console.error('demasiado corta: ocho caracteres como mínimo'); process.exit(1); }
  const salt = crypto.randomBytes(16).toString('hex');
  writeSettings({ auth: { user, salt, hash: hashPass(pass, salt) }, defaultPass: false });
  console.log('guardado el hash en settings.json (la contraseña no se guarda).');
  process.exit(0);
}

/** The address the TV must dial: a loopback host header would be unreachable from it. */
function lanAddress() {
  if (process.env.KIOSKCAST_HOST) return process.env.KIOSKCAST_HOST;
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return '127.0.0.1';
}

const tvs = new Map();
const waiters = new Map();

/**
 * Names and groups are decided in the portal, so they live in settings.json and survive a hub
 * restart; the TV only ever reports its device name, which the label overrides.
 */
let labels = readSettings().labels || {};
let groups = readSettings().groups || {};

const groupOf = (id) => Object.keys(groups).find((g) => groups[g].includes(id)) || '';

/** Who a portal action reaches: `all`, `group:<name>`, or one TV id. */
function targetsOf(target) {
  const t = String(target || '');
  if (t === 'all') return [...tvs.keys()];
  if (t.startsWith('group:')) return (groups[t.slice(6)] || []).filter((id) => tvs.has(id));
  return tvs.has(t) ? [t] : [];
}

const IMAGE = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;
const VIDEO = /\.(mp4|mkv|webm|m4v|mov)$/i;

function send(res, code, body, type = 'application/json; charset=utf-8') {
  const buf = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(buf) });
  res.end(buf);
}

function redirect(res, to) {
  res.writeHead(302, { Location: to });
  res.end();
}

const page = (name) => fs.readFileSync(path.join(UI, name), 'utf8');

/** The portal's own static files: an SVG handed back as `text/plain` never paints. */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
};

function readRaw(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 65536) { reject(new Error('body too large')); req.destroy(); }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

async function readBody(req) {
  const raw = await readRaw(req);
  try { return raw ? JSON.parse(raw) : {}; } catch (e) { throw e; }
}

const formOf = (raw) => {
  const out = {};
  for (const pair of raw.split('&')) {
    const i = pair.indexOf('=');
    if (i < 0) continue;
    out[decodeURIComponent(pair.slice(0, i).replace(/\+/g, ' '))] =
      decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' '));
  }
  return out;
};

const authorized = (url) => !TOKEN || url.searchParams.get('token') === TOKEN;

/** Absolute path inside the chosen media folder, or null when it escapes. */
function mediaPath(rel) {
  const abs = path.resolve(mediaRoot, rel.replace(/^[/\\]+/, ''));
  const rootWithSep = mediaRoot.endsWith(path.sep) ? mediaRoot : mediaRoot + path.sep;
  return abs === mediaRoot || abs.startsWith(rootWithSep) ? abs : null;
}

/** The "My computer" level of the picker: `C:\` has no parent, so drives need their own page. */
const MY_COMPUTER = '::';

function driveRoots() {
  if (process.platform !== 'win32') return [{ name: '/', path: '/' }];
  const out = [];
  for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    const p = letter + ':\\';
    try { if (fs.statSync(p).isDirectory()) out.push({ name: letter + ':', path: p }); } catch (e) { }
  }
  return out;
}

/** Directory names under a path, for the folder picker. Only names: no file contents. */
function listFolders(dir) {
  if (!dir || dir === MY_COMPUTER) return { dir: MY_COMPUTER, parent: null, computer: true, items: driveRoots() };
  const abs = path.resolve(dir);
  const items = [];
  try {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (e.isDirectory() && !e.name.startsWith('.')) items.push({ name: e.name, path: path.join(abs, e.name) });
    }
  } catch (e) { return { dir: abs, parent: MY_COMPUTER, error: 'sin permiso para leer esa carpeta', items }; }
  items.sort((a, b) => a.name.localeCompare(b.name));
  const parent = path.dirname(abs);
  return { dir: abs, parent: parent === abs ? MY_COMPUTER : parent, items };
}

function kindOf(name) {
  return IMAGE.test(name) ? 'image' : VIDEO.test(name) ? 'video' : null;
}

function listMedia(rel) {
  const abs = mediaPath(rel ?? '');
  if (!abs || !fs.existsSync(abs)) return [];
  return fs.readdirSync(abs, { withFileTypes: true })
    .filter((e) => !e.name.startsWith('.'))
    .map((e) => {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) return { name: e.name, dir: true, path: childRel };
      const kind = kindOf(e.name);
      if (!kind) return null;
      const st = fs.statSync(path.join(abs, e.name));
      return { name: e.name, dir: false, kind, path: childRel, size: st.size, mtime: st.mtimeMs };
    })
    .filter(Boolean)
    .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
}

function deliver(tvId, cmd) {
  const tv = tvs.get(tvId);
  if (!tv) return false;
  const waiter = waiters.get(tvId);
  if (waiter) {
    waiters.delete(tvId);
    clearTimeout(waiter.timer);
    send(waiter.res, 200, { cmd });
    return true;
  }
  tv.queue.push(cmd);
  return true;
}

/** Absolute URL the TV can dial: a loopback host header would be unreachable from it. */
function mediaUrl(req, rel) {
  const hostHeader = (req.headers.host || '').split(':')[0];
  const hubHost = ['127.0.0.1', 'localhost', '::1', ''].includes(hostHeader) ? lanAddress() : hostHeader;
  const u = new URL(`http://${hubHost}:${PORT}/media`);
  u.searchParams.set('f', rel);
  if (TOKEN) u.searchParams.set('token', TOKEN);
  return u.toString();
}

/** The command that paints one file, or null when it is not playable media. */
function showCmd(req, rel) {
  const abs = mediaPath(rel);
  if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
  const kind = kindOf(path.basename(abs));
  if (!kind) return null;
  return { action: 'show', kind, name: path.basename(abs), url: mediaUrl(req, rel) };
}

/**
 * A playlist lives on the hub but is consumed by the TV: each finished piece asks /tv/next for the
 * following one, so a three-minute clip gets all three minutes and a photo gets the dwell chosen in
 * the portal. The loop dies with the hub process — nothing is written to disk.
 */
function loopCmd(req, tv) {
  const loop = tv.loop;
  if (!loop || !loop.items.length) return null;
  loop.cursor %= loop.items.length;
  for (let i = 0; i < loop.items.length; i++) {
    const cmd = showCmd(req, loop.items[loop.cursor]);
    loop.cursor = (loop.cursor + 1) % loop.items.length;
    if (cmd) return { ...cmd, loop: true, dwell: loop.dwell };
  }
  tv.loop = null;   // every file in the list disappeared
  return null;
}

function streamFile(req, res, abs, contentType) {
  const stat = fs.statSync(abs);
  const range = req.headers.range;
  const headers = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Up-Media-Size': String(stat.size),
  };
  let start = 0;
  let end = stat.size - 1;
  let code = 200;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      if (m[1]) start = Number(m[1]);
      if (m[2]) end = Number(m[2]);
      else end = Math.min(stat.size - 1, start + 4 * 1024 * 1024 - 1);
      if (start > end || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        return res.end();
      }
      code = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
    }
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(code, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(abs, { start, end }).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  try {
    if (p === '/login' && req.method === 'POST') {
      if (!auth) return send(res, 400, { error: 'el hub no tiene usuario definido' });
      const ip = req.socket.remoteAddress || '?';
      if (blocked(ip)) return send(res, 429, { error: 'demasiados intentos: espera cinco minutos' });
      const f = formOf(await readRaw(req));
      const user = String(f.user || '').trim();
      const ok = user === auth.user && passwordMatches(String(f.pass || ''));
      noteAttempt(ip, !ok);
      if (!ok) {
        const message = blocked(ip)
          ? 'Demasiados intentos: espera cinco minutos.' : 'Usuario o contraseña incorrectos.';
        return send(res, blocked(ip) ? 429 : 401,
          page('login.html').replace('<!--error-->', `<p class="bad">${message}</p>`), 'text/html; charset=utf-8');
      }
      res.setHeader('Set-Cookie',
        `${SESSION_COOKIE}=${sessionCookie(user)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`);
      return redirect(res, '/');
    }
    if (p === '/logout') {
      const found = /(?:^|;\s*)kioskcast_session=([^;]+)/.exec(req.headers.cookie || '');
      if (found) revoked.add(decodeURIComponent(found[1]));
      res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
      return redirect(res, '/login');
    }
    if (needsLogin(p) && !userFromSession(req.headers.cookie)) {
      if (p.startsWith('/api/')) return send(res, 401, { error: 'sesión' });
      return redirect(res, '/login');
    }

    if (p === '/tv/register' && req.method === 'POST') {
      if (!authorized(url)) return send(res, 401, { error: 'token' });
      const b = await readBody(req);
      if (!b.id) return send(res, 400, { error: 'id' });
      const prev = tvs.get(b.id);
      tvs.set(b.id, {
        id: b.id, device: b.name || 'TV', name: labels[b.id] || b.name || 'TV',
        model: b.model || '', ip: req.socket.remoteAddress,
        watch: b.watch !== false, apps: Array.isArray(b.apps) ? b.apps : (prev ? prev.apps || [] : []),
        queue: prev ? prev.queue : [], loop: prev ? prev.loop || null : null, lastSeen: Date.now(),
      });
      return send(res, 200, { ok: true });
    }

    if (p === '/tv/poll' && req.method === 'GET') {
      if (!authorized(url)) return send(res, 401, { error: 'token' });
      const id = url.searchParams.get('id');
      const tv = tvs.get(id);
      if (!tv) return send(res, 404, { error: 'unknown tv' });
      tv.lastSeen = Date.now();
      if (tv.queue.length) return send(res, 200, { cmd: tv.queue.shift() });
      const wait = Math.min(Number(url.searchParams.get('wait') || 25), 60) * 1000;
      const timer = setTimeout(() => {
        waiters.delete(id);
        send(res, 204, '');
      }, wait);
      waiters.set(id, { res, timer });
      req.on('close', () => {
        if (waiters.get(id)?.res === res) { waiters.delete(id); clearTimeout(timer); }
      });
      return;
    }

    /** The TV comes back for the next piece of the playlist when the one it has finishes. */
    if (p === '/tv/next' && req.method === 'GET') {
      if (!authorized(url)) return send(res, 401, { error: 'token' });
      const tv = tvs.get(url.searchParams.get('id'));
      if (!tv) return send(res, 404, { error: 'unknown tv' });
      tv.lastSeen = Date.now();
      const cmd = loopCmd(req, tv);
      return cmd ? send(res, 200, { cmd }) : send(res, 204, '');
    }

    if (p === '/api/state') {
      if (!authorized(url)) return send(res, 401, { error: 'token' });
      const now = Date.now();
      return send(res, 200, {
        mediaRoot, tokenRequired: Boolean(TOKEN), authOn: Boolean(auth),
        defaultPass, portalUser: auth ? auth.user : '',
        logged: !auth || Boolean(userFromSession(req.headers.cookie)),
        tvs: [...tvs.values()].map((t) => ({
          id: t.id, name: t.name, device: t.device, model: t.model, ip: t.ip, watch: t.watch,
          apps: t.apps, group: groupOf(t.id),
          loop: t.loop ? { count: t.loop.items.length, dwell: t.loop.dwell } : null,
          online: now - t.lastSeen < 70000, pending: t.queue.length,
        })),
        groups,
      });
    }

    if (p === '/api/media') {
      if (!authorized(url)) return send(res, 401, { error: 'token' });
      const dir = url.searchParams.get('dir') || '';
      return send(res, 200, { dir, items: listMedia(dir), root: mediaRoot });
    }

    if (p === '/api/root') {
      if (!authorized(url)) return send(res, 401, { error: 'token' });
      if (req.method === 'GET') return send(res, 200, { root: mediaRoot, exists: fs.existsSync(mediaRoot) });
      const b = await readBody(req);
      const abs = path.resolve(String(b.path || ''));
      if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return send(res, 400, { error: 'esa carpeta no existe' });
      mediaRoot = abs;
      writeSettings({ media: abs });
      console.log('carpeta de medios →', abs);
      return send(res, 200, { ok: true, root: abs });
    }

    if (p === '/api/folders') {
      if (!authorized(url)) return send(res, 401, { error: 'token' });
      return send(res, 200, listFolders(url.searchParams.get('dir') || mediaRoot));
    }

    if (p === '/api/send' && req.method === 'POST') {
      if (!authorized(url)) return send(res, 401, { error: 'token' });
      const b = await readBody(req);
      const cmd = showCmd(req, b.path || '');
      if (!cmd) return send(res, 400, { error: 'el archivo no está en la carpeta de medios o no es reproducible' });
      const targets = targetsOf(b.target);
      // A single send is a deliberate interruption: it cancels any playlist those TVs were running.
      const done = targets.filter((id) => {
        const tv = tvs.get(id);
        if (!tv) return false;
        tv.loop = null;
        return deliver(id, { ...cmd });
      });
      return send(res, 200, { ok: done.length > 0, sent: done.length });
    }

    /** Queue a playlist on the TVs and start it with its first piece. */
    if (p === '/api/loop' && req.method === 'POST') {
      if (!authorized(url)) return send(res, 401, { error: 'token' });
      const b = await readBody(req);
      const paths = (Array.isArray(b.paths) ? b.paths : []).filter((s) => showCmd(req, s));
      if (!paths.length) return send(res, 400, { error: 'ningún archivo seleccionado es reproducible' });
      const dwell = Math.max(2, Math.min(600, Number(b.dwell) || 8));
      const targets = targetsOf(b.target);
      let done = 0;
      for (const t of targets) {
        const tv = tvs.get(t);
        if (!tv) continue;
        tv.loop = { items: paths, cursor: 1 % paths.length, dwell };
        const first = showCmd(req, paths[0]);
        if (deliver(t, { ...first, loop: true, dwell })) done++;
      }
      return send(res, 200, { ok: done > 0, sent: done, count: paths.length, dwell });
    }

    if (p === '/api/command' && req.method === 'POST') {
      if (!authorized(url)) return send(res, 401, { error: 'token' });
      const b = await readBody(req);
      const targets = targetsOf(b.target);
      let done = 0;
      for (const t of targets) {
        const tv = tvs.get(t);
        if (!tv) continue;
        if (b.action === 'unloop') tv.loop = null;
        deliver(t, { action: b.action, pkg: b.pkg });
        done++;
      }
      return send(res, 200, { ok: done > 0, sent: done });
    }

    /**
     * Portal bookkeeping. `label` renames a TV (empty goes back to the name the TV itself reports);
     * `member` puts it in a group, and since a TV only belongs to one group it is first removed from
     * the previous one; `rename` and `drop` fix a group name typed wrong.
     */
    if (p === '/api/organize' && req.method === 'POST') {
      if (!authorized(url)) return send(res, 401, { error: 'token' });
      const b = await readBody(req);
      const cut = (s) => String(s || '').trim().slice(0, 40);
      if (b.action === 'label') {
        const tv = tvs.get(b.id);
        if (!tv) return send(res, 400, { error: 'ese TV no está registrado' });
        const name = cut(b.name);
        if (name) labels[b.id] = name; else delete labels[b.id];
        tv.name = name || tv.device || 'TV';
        writeSettings({ labels });
        return send(res, 200, { ok: true, name: tv.name });
      }
      if (b.action === 'member') {
        const known = tvs.has(b.id) || Object.keys(groups).some((g) => groups[g].includes(b.id));
        if (!known) return send(res, 400, { error: 'ese TV no está registrado' });
        for (const g of Object.keys(groups)) groups[g] = groups[g].filter((id) => id !== b.id);
        const to = cut(b.group);
        if (to) groups[to] = [...(groups[to] || []), b.id];
        writeSettings({ groups });
        return send(res, 200, { ok: true, group: to });
      }
      const from = cut(b.from);
      if (!groups[from]) return send(res, 400, { error: 'ese grupo no existe' });
      if (b.action === 'drop') {
        delete groups[from];
      } else if (b.action === 'rename') {
        const to = cut(b.to);
        if (!to) return send(res, 400, { error: 'el grupo necesita nombre' });
        if (groups[to]) return send(res, 400, { error: `ya existe un grupo llamado ${to}` });
        groups[to] = groups[from];
        delete groups[from];
      } else return send(res, 400, { error: 'acción desconocida' });
      writeSettings({ groups });
      return send(res, 200, { ok: true, groups });
    }

    /**
     * Cambio de contraseña desde el propio portal. Pide la actual aunque ya haya sesión: si alguien
     * dejó la página abierta en un mostrador, esa sesión sola no sirve para quedarse con el hub.
     * La cookie vieja se retira, así que los demás equipos vuelven a la pantalla de acceso.
     */
    if (p === '/api/password' && req.method === 'POST') {
      if (!authorized(url)) return send(res, 401, { error: 'token' });
      const user = userFromSession(req.headers.cookie);
      if (!user) return send(res, 401, { error: 'sesión' });
      const b = await readBody(req);
      if (String(b.user || '').trim() !== auth.user) return send(res, 403, { error: 'el usuario no coincide' });
      const current = String(b.current || '');
      if (!passwordMatches(current)) {
        const ip = req.socket.remoteAddress || '?';
        noteAttempt(ip, true);
        if (blocked(ip)) return send(res, 429, { error: 'demasiados intentos: espera cinco minutos' });
        return send(res, 401, { error: 'la contraseña actual no es correcta' });
      }
      noteAttempt(req.socket.remoteAddress || '?', false);
      const next = String(b.next || '');
      if (next.length < 8) return send(res, 400, { error: 'ocho caracteres como mínimo para la nueva' });
      if (next === current) return send(res, 400, { error: 'la nueva es igual a la actual' });
      const salt = crypto.randomBytes(16).toString('hex');
      auth = writeSettings({ auth: { user: auth.user, salt, hash: hashPass(next, salt) }, defaultPass: false }).auth;
      defaultPass = false;
      const found = /(?:^|;\s*)kioskcast_session=([^;]+)/.exec(req.headers.cookie || '');
      if (found) revoked.add(decodeURIComponent(found[1]));
      res.setHeader('Set-Cookie',
        `${SESSION_COOKIE}=${sessionCookie(user)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`);
      console.log('contraseña del portal cambiada para', auth.user);
      return send(res, 200, { ok: true });
    }

    if (p === '/media') {
      if (!authorized(url)) return send(res, 401, { error: 'token' });
      const abs = mediaPath(url.searchParams.get('f') || '');
      if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) return send(res, 404, { error: 'not found' });
      const ext = path.extname(abs).toLowerCase();
      const type = ext === '.mp4' || ext === '.m4v' ? 'video/mp4' : ext === '.webm' ? 'video/webm'
        : ext === '.mkv' ? 'video/x-matroska' : ext === '.mov' ? 'video/quicktime'
        : ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif'
        : ext === '.avif' ? 'image/avif' : ext === '.bmp' ? 'image/bmp' : 'image/jpeg';
      return streamFile(req, res, abs, type);
    }

    if (req.method !== 'GET') return send(res, 405, { error: 'method' });
    if (p === '/login') return send(res, 200, page('login.html'), 'text/html; charset=utf-8');
    const file = p === '/' ? 'index.html' : p.slice(1);
    const abs = path.resolve(UI, file.replace(/^[/\\]+/, ''));
    if (abs !== UI && !abs.startsWith(UI + path.sep)) return send(res, 403, { error: 'forbidden' });
    if (!fs.existsSync(abs)) return send(res, 404, { error: 'not found' });
    return streamFile(req, res, abs, MIME[path.extname(abs).toLowerCase()] || 'text/plain');
  } catch (e) {
    return send(res, 500, { error: String(e && e.message || e) });
  }
});

// KIOSKCAST_MDNS=0 leaves the TVs alone: two hubs on the same LAN would fight for the same screen,
// so a second one (a portable test, a USB stick brought to a shop that already has a hub) can stay quiet.
const MDNS = process.env.KIOSKCAST_MDNS !== '0';
let bonjour;
if (MDNS) {
  bonjour = new Bonjour();
  // The SRV target has to be a name inside the mDNS domain. Node's default is os.hostname(), and on
  // Windows that comes back bare ("DESKTOP-D76IUT7"), so an Android TV reads our PTR and SRV, asks a
  // follow-up address query for the single-label name, gets nothing it will accept and fails the
  // resolve forever — the hub is "found" and never reachable.
  const mdnsHost = `${os.hostname().split('.')[0]}.local`;
  const announcement = bonjour.publish({
    name: process.env.KIOSKCAST_MDNS_NAME || 'KioskCast hub',
    type: 'kioskcast',
    host: mdnsHost,
    port: PORT,
    txt: { token: TOKEN ? '1' : '0' },
  });
  announcement.on('error', (e) => console.log('mDNS no anunciado:', e.message));
}

server.listen(PORT, () => {
  console.log(`KioskCast hub  http://${lanAddress()}:${PORT}`);
  console.log(`  medios:   ${mediaRoot}`);
  console.log(`  token:    ${TOKEN ? 'activo' : 'sin token (solo LAN de confianza)'}`);
  console.log(`  portal:   ${auth ? 'con inicio de sesión para ' + auth.user : 'abierto (sin credencial guardada)'}`);
  console.log(`  mDNS:     ${MDNS ? '_kioskcast._tcp publicado' : 'apagado (los TVs no te verán solos)'}`);
});

/**
 * Puente con la nube. Apagado por defecto: solo existe si la consola dio una dirección y un token.
 * Va después de `listen` para que el hub ya atienda a los TVs pase lo que pase con la red de fuera.
 */
startCloud({
  url: process.env.KIOSKCAST_CLOUD_URL || '',
  token: process.env.KIOSKCAST_CLOUD_TOKEN || '',
  snapshot: () => [...tvs.values()].map((t) => ({
    id: t.id,
    name: t.name,
    online: Date.now() - t.lastSeen < 70000,
    mode: t.loop ? 'loop' : 'idle',
    model: t.model || null,
    ip: t.ip ? String(t.ip).replace(/^::ffff:/, '') : null,
    watch: t.watch,
    loop: t.loop ? { count: t.loop.items.length, dwell: t.loop.dwell } : null,
    apps: Array.isArray(t.apps) ? t.apps : [],
  })),
  command: (id, action) => {
    const tv = tvs.get(id);
    if (!tv) return false;
    // «Parar» corta también la lista montada: si no, el TV pediría la siguiente pieza y seguiría.
    if (action === 'stop') tv.loop = null;
    return deliver(id, { action });
  },
});
