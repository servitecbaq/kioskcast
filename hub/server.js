// KioskCast Hub — servidor único: REST + WebSocket + UDP discovery + SQLite + estáticos.
// Piezas: Express (panel/API), ws (canal con los TV y eventos al panel), better-sqlite3
// (estado), multer (subida de medios con SHA-256) y dgram (descubrimiento UDP en 8422).
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import dgram from 'node:dgram';
import express from 'express';
import multer from 'multer';
import Database from 'better-sqlite3';
import { WebSocketServer } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const PUBLIC_DIR = path.join(ROOT, 'public');
const MEDIA_DIR = path.join(PUBLIC_DIR, 'media');
const SHOTS_DIR = path.join(DATA_DIR, 'shots');
const SECRET_FILE = path.join(DATA_DIR, 'hub-secret.json');
const DB_FILE = path.join(DATA_DIR, 'kioskcast.db');

const PORT = Number(process.env.KIOSKCAST_PORT || 8421);
const UDP_PORT = Number(process.env.KIOSKCAST_UDP_PORT || 8422);
const HEARTBEAT_MS = 30_000;
const OFFLINE_MS = 90_000;
const WS_PATH = '/ws';
const MEDIA_EXT = new Set(['.mp4', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.apng']);
const MIME_BY_EXT = {
  '.mp4': 'video/mp4', '.png': 'image/png', '.apng': 'image/apng',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
};
const ACTIONS = new Set([
  'PLAY_LOOP', 'STOP', 'PAUSE', 'RELOAD_AGENT', 'LIST_APPS',
  'LAUNCH_APP', 'VOLUME', 'SCREEN_SNAP', 'KIOSCO',
]);
const VOLUME_OPS = new Set(['up', 'down', 'mute', 'unmute', 'set']);
const MAX_SHOT_BYTES = 3 * 1024 * 1024;
const MAX_LOG_ROWS = 2000;
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const SESSION_COOKIE = 'kc_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_LOGIN_FAILS = 5;
const LOGIN_LOCK_MS = 5 * 60 * 1000;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.mkdirSync(SHOTS_DIR, { recursive: true });

// ---------------------------------------------------------------- secreto del hub
function loadOrCreateSecret() {
  if (fs.existsSync(SECRET_FILE)) {
    try {
      const j = JSON.parse(fs.readFileSync(SECRET_FILE, 'utf8'));
      if (j.secret && /^[a-f0-9]{64}$/.test(j.secret)) return j.secret;
    } catch { /* regenerar si el archivo está roto */ }
  }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(SECRET_FILE, JSON.stringify({ secret, created: Date.now() }, null, 2) + '\n');
  return secret;
}
const HUB_SECRET = loadOrCreateSecret();

// ---------------------------------------------------------------- contraseña del portal
function loadAuth() {
  if (!fs.existsSync(AUTH_FILE)) return null;
  try {
    const j = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
    if (j.user && /^[a-f0-9]{32}$/.test(j.salt) && /^[a-f0-9]{128}$/.test(j.hash)) return j;
  } catch { /* archivo roto: se regenera con --set-password */ }
  return null;
}
const AUTH = loadAuth();

function hashPassword(password, saltHex) {
  return crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64).toString('hex');
}

function askPassword(rl, q) {
  return new Promise((resolve) => {
    rl.question(q, (a) => { rl.output.write('\n'); resolve(a); });
    rl._writeToOutput = (s) => { if (s === q) rl.output.write(s); };
  });
}

if (process.argv.includes('--set-password')) {
  const i = process.argv.indexOf('--set-password');
  const arg = process.argv[i + 1];
  const user = (arg && !arg.startsWith('-')) ? arg : 'servitecbaq';
  let password = '';
  if (process.stdin.isTTY && process.stdout.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const p1 = await askPassword(rl, 'Contraseña del portal: ');
    const p2 = await askPassword(rl, 'Repite la contraseña: ');
    rl.close();
    if (p1 !== p2) { console.log('No coinciden. Vuelve a intentarlo.'); process.exit(1); }
    if (p1.length < 6) { console.log('La contraseña necesita al menos 6 caracteres.'); process.exit(1); }
    password = p1;
  } else {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    password = Buffer.concat(chunks).toString('utf8').split(/\r?\n/)[0].trim();
    if (!password) { console.log('Sin entrada. Ejecútalo en una terminal.'); process.exit(1); }
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const auth = { user, salt, hash: hashPassword(password, salt), updated: Date.now() };
  fs.writeFileSync(AUTH_FILE, JSON.stringify(auth, null, 2) + '\n');
  console.log(`Contraseña del portal guardada para «${user}» en hub/data/auth.json (no se versiona).`);
  process.exit(0);
}

// sesiones del panel: token aleatorio en el servidor, cookie HttpOnly de 12 h
const sessions = new Map();   // token -> { user, expires }
const loginFails = new Map(); // ip -> { n, until }

function sessionTokenOf(cookieHeader) {
  if (!cookieHeader) return null;
  const m = /(?:^|;\s*)kc_session=([a-f0-9]{48})/.exec(cookieHeader);
  return m ? m[1] : null;
}

function hasSession(req) {
  const token = sessionTokenOf(req.headers.cookie);
  if (!token) return false;
  const s = sessions.get(token);
  if (!s) return false;
  if (Date.now() > s.expires) { sessions.delete(token); return false; }
  return true;
}

// ---------------------------------------------------------------- IP local en la LAN
function lanIp() {
  const ifs = os.networkInterfaces();
  const all = [];
  for (const list of Object.values(ifs)) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) all.push(a.address);
    }
  }
  const pick = (re) => all.find((a) => re.test(a));
  return pick(/^192\.168\./) || pick(/^10\./) || pick(/^172\.(1[6-9]|2\d|3[01])\./) || all[0] || '127.0.0.1';
}
const HUB_IP = lanIp();

// ---------------------------------------------------------------- base de datos
const db = new Database(DB_FILE);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS screens (
    device_id TEXT PRIMARY KEY,
    name TEXT DEFAULT '',
    model TEXT DEFAULT '',
    ip TEXT DEFAULT '',
    connected INTEGER DEFAULT 0,
    last_seen INTEGER DEFAULT 0,
    foreground_app TEXT DEFAULT '',
    apps TEXT DEFAULT '[]',
    current_hash TEXT DEFAULT '',
    volume TEXT DEFAULT '',
    shot_at INTEGER DEFAULT 0,
    kiosk_hold INTEGER DEFAULT 0,
    first_seen INTEGER
  );
  CREATE TABLE IF NOT EXISTS media (
    name TEXT PRIMARY KEY,
    sha256 TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    mime TEXT NOT NULL,
    uploaded_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS playlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    items TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    members TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    who TEXT NOT NULL,
    text TEXT NOT NULL
  );
`);
db.prepare('UPDATE screens SET connected = 0').run();
if (db.prepare(`SELECT 1 FROM pragma_table_info('playlists') WHERE name = 'duration'`).get()) {
  db.exec('ALTER TABLE playlists DROP COLUMN duration');
}
// bases de datos de versiones anteriores: estas columnas llegaron con el control remoto
for (const [col, decl] of [
  ['volume', "TEXT DEFAULT ''"],
  ['shot_at', 'INTEGER DEFAULT 0'],
  ['kiosk_hold', 'INTEGER DEFAULT 0'],
]) {
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('screens') WHERE name = ?`).get(col)) {
    db.exec(`ALTER TABLE screens ADD COLUMN ${col} ${decl}`);
  }
}

const insLog = db.prepare('INSERT INTO logs (ts, who, text) VALUES (?, ?, ?)');
function addLog(who, text) {
  insLog.run(Date.now(), who, text);
  const { id, ts } = db.prepare('SELECT id, ts FROM logs ORDER BY id DESC LIMIT 1').get();
  const row = { id, ts, who, text };
  broadcastToPanels({ type: 'log', log: row });
  if (id % 50 === 0) db.prepare('DELETE FROM logs WHERE id < ?').run(id - MAX_LOG_ROWS);
  return row;
}

// ---------------------------------------------------------------- estado en vivo de los TV
const tvs = new Map();      // deviceId -> { ws, name, model, ip, lastSeen, lastMsg }
const panels = new Set();   // WebSocket del panel
let cmdSeq = 0;
const pending = new Map();  // id -> { deviceId, name, action, at }

function broadcastToPanels(msg) {
  const data = JSON.stringify(msg);
  for (const ws of panels) if (ws.readyState === ws.OPEN) ws.send(data);
}

function screenRows() {
  const inGroup = new Map();
  for (const g of db.prepare('SELECT name, members FROM groups ORDER BY name').all()) {
    for (const id of JSON.parse(g.members || '[]')) {
      if (!inGroup.has(id)) inGroup.set(id, []);
      inGroup.get(id).push(g.name);
    }
  }
  return db.prepare('SELECT * FROM screens ORDER BY name, device_id').all().map((r) => ({
    id: r.device_id,
    name: r.name || r.device_id,
    model: r.model,
    ip: r.ip,
    online: r.connected === 1,
    lastSeen: r.last_seen,
    foregroundApp: r.foreground_app,
    apps: JSON.parse(r.apps || '[]'),
    currentHash: r.current_hash,
    volume: r.volume ? JSON.parse(r.volume) : null,
    shotAt: r.shot_at || 0,
    kioskHold: r.kiosk_hold === 1,
    groups: inGroup.get(r.device_id) || [],
  }));
}

function pushScreens() {
  broadcastToPanels({ type: 'screens', screens: screenRows() });
}

/** Node anota las IPv4 como mapeadas (::ffff:192.168…); el panel quiere una IP legible. */
function cleanIp(addr) {
  const s = String(addr || '');
  return s.startsWith('::ffff:') ? s.slice(7) : s;
}

function volumeOf(v) {  if (!v || typeof v !== 'object') return null;
  const level = Number(v.level);
  const max = Number(v.max);
  if (!Number.isFinite(level) || !Number.isFinite(max)) return null;
  return { level, max, muted: v.muted === true };
}

function mediaTypeOf(name) {
  const ext = path.extname(name).toLowerCase();
  if (ext === '.mp4') return 'video';
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.apng'].includes(ext)) return 'image';
  return 'other';
}

function mediaUrl(name) {
  return `http://${HUB_IP}:${PORT}/media/${encodeURIComponent(name)}`;
}

// Las capturas de pantalla viven en data/ (no en public/): solo las ve el panel, con sesión.
function shotPath(deviceId) {
  const safe = String(deviceId).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64);
  if (!safe) return null;
  const p = path.join(SHOTS_DIR, `${safe}.jpg`);
  return path.dirname(p) === SHOTS_DIR ? p : null;
}

// ---------------------------------------------------------------- comandos hacia un TV
function deliver(tv, action, extra = {}) {
  const id = `c${++cmdSeq}`;
  const msg = { type: 'command', id, action, ...extra };
  try {
    tv.ws.send(JSON.stringify(msg));
  } catch {
    return false;
  }
  pending.set(id, { deviceId: tv.deviceId, name: tv.name, action, at: Date.now() });
  setTimeout(() => {
    const p = pending.get(id);
    if (p) {
      pending.delete(id);
      addLog('hub', `sin respuesta de «${p.name}» a ${p.action}`);
    }
  }, 30_000);
  return true;
}

// ---------------------------------------------------------------- Express
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

const asyncH = (fn) => (req, res) => fn(req, res).catch((e) => {
  addLog('hub', `error en ${req.method} ${req.path}: ${e.message}`);
  res.status(500).json({ error: 'error interno del hub' });
});

// ---------------------------------------------------------------- sesión del panel
app.post('/api/login', (req, res) => {
  const ip = req.socket.remoteAddress || '?';
  const f = loginFails.get(ip);
  if (f && f.until > Date.now()) return res.status(429).json({ error: 'demasiados intentos; espera unos minutos' });
  if (!AUTH) return res.status(400).json({ error: 'el hub aún no tiene contraseña: ejecuta «node server.js --set-password»' });
  const user = String(req.body.user || '').trim();
  const password = String(req.body.password || '');
  const given = Buffer.from(hashPassword(password, AUTH.salt), 'hex');
  const expected = Buffer.from(AUTH.hash, 'hex');
  const ok = user === AUTH.user && given.length === expected.length && crypto.timingSafeEqual(given, expected);
  if (!ok) {
    const fresh = !f || (f.until && f.until <= Date.now());
    const n = (fresh ? 0 : f.n) + 1;
    loginFails.set(ip, { n, until: n >= MAX_LOGIN_FAILS ? Date.now() + LOGIN_LOCK_MS : 0 });
    addLog('panel', `acceso fallido desde ${ip} (${n}/${MAX_LOGIN_FAILS})`);
    return res.status(401).json({ error: 'usuario o contraseña incorrectos' });
  }
  loginFails.delete(ip);
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { user, expires: Date.now() + SESSION_TTL_MS });
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.round(SESSION_TTL_MS / 1000)}`);
  addLog('panel', `sesión iniciada (${user})`);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  const token = sessionTokenOf(req.headers.cookie);
  if (token) sessions.delete(token);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const token = sessionTokenOf(req.headers.cookie);
  const s = token ? sessions.get(token) : null;
  if (!s || Date.now() > s.expires) return res.status(401).json({ error: 'sin sesión' });
  res.json({ ok: true, user: s.user });
});

app.use('/api', (req, res, next) => {
  if (hasSession(req)) return next();
  res.status(401).json({ error: 'sesión requerida' });
});

app.get('/api/health', (req, res) => {
  const total = db.prepare('SELECT COUNT(*) AS n FROM screens').get().n;
  const online = db.prepare('SELECT COUNT(*) AS n FROM screens WHERE connected = 1').get().n;
  res.json({ ok: true, name: os.hostname(), host: HUB_IP, port: PORT, udpPort: UDP_PORT, uptime: Math.round(process.uptime()), screens: { online, total }, media: db.prepare('SELECT COUNT(*) AS n FROM media').get().n });
});

app.get('/api/screens', (req, res) => res.json({ screens: screenRows() }));

// Última captura de pantalla de una pantalla. Detrás de la sesión del panel.
app.get('/api/shot/:id', asyncH(async (req, res) => {
  const p = shotPath(req.params.id);
  if (!p) return res.status(400).json({ error: 'identificador de pantalla inválido' });
  const jpg = await fsp.readFile(p).catch(() => null);
  if (!jpg) return res.status(404).json({ error: 'esa pantalla aún no ha enviado ninguna captura' });
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.type('image/jpeg').send(jpg);
}));

app.get('/api/media', (req, res) => {
  const media = db.prepare('SELECT * FROM media ORDER BY name').all().map((m) => ({
    name: m.name, sha256: m.sha256, bytes: m.bytes, type: mediaTypeOf(m.name), uploadedAt: m.uploaded_at,
  }));
  res.json({ media });
});

app.get('/api/playlists', (req, res) => {
  const lists = db.prepare('SELECT * FROM playlists ORDER BY name').all().map((p) => ({
    id: p.id, name: p.name, items: JSON.parse(p.items), updatedAt: p.updated_at,
  }));
  res.json({ playlists: lists });
});

app.post('/api/playlists', (req, res) => {
  const name = String(req.body.name || '').trim();
  const items = (Array.isArray(req.body.items) ? req.body.items : []).map(String);
  if (!name) return res.status(400).json({ error: 'la lista necesita nombre' });
  if (!items.length) return res.status(400).json({ error: 'la lista está vacía' });
  const missing = items.filter((n) => !db.prepare('SELECT 1 FROM media WHERE name = ?').get(n));
  if (missing.length) return res.status(400).json({ error: `medios desconocidos: ${missing.join(', ')}` });
  const now = Date.now();
  db.prepare(`INSERT INTO playlists (name, items, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET items = excluded.items, updated_at = excluded.updated_at`)
    .run(name, JSON.stringify(items), now);
  addLog('panel', `lista «${name}» guardada (${items.length} piezas)`);
  res.json({ ok: true });
});

app.delete('/api/playlists/:id', (req, res) => {
  const r = db.prepare('DELETE FROM playlists WHERE id = ?').run(Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'la lista no existe' });
  addLog('panel', 'lista eliminada');
  res.json({ ok: true });
});

// ---------------------------------------------------------------- grupos de pantallas
app.get('/api/groups', (req, res) => {
  const groups = db.prepare('SELECT * FROM groups ORDER BY name').all().map((g) => ({
    id: g.id, name: g.name, members: JSON.parse(g.members || '[]'), updatedAt: g.updated_at,
  }));
  res.json({ groups });
});

app.post('/api/groups', (req, res) => {
  const name = String(req.body.name || '').trim();
  const members = [...new Set((Array.isArray(req.body.members) ? req.body.members : []).map(String))];
  if (!name) return res.status(400).json({ error: 'el grupo necesita nombre' });
  if (!members.length) return res.status(400).json({ error: 'elige al menos una pantalla' });
  const known = new Set(db.prepare('SELECT device_id FROM screens').all().map((r) => r.device_id));
  const bad = members.filter((id) => !known.has(id));
  if (bad.length) return res.status(400).json({ error: `pantallas no registradas: ${bad.join(', ')}` });
  const now = Date.now();
  db.prepare(`INSERT INTO groups (name, members, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET members = excluded.members, updated_at = excluded.updated_at`)
    .run(name, JSON.stringify(members), now);
  addLog('panel', `grupo «${name}» con ${members.length} pantalla(s)`);
  pushScreens();
  res.json({ ok: true });
});

app.delete('/api/groups/:id', (req, res) => {
  const r = db.prepare('DELETE FROM groups WHERE id = ?').run(Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'el grupo no existe' });
  addLog('panel', 'grupo eliminado');
  pushScreens();
  res.json({ ok: true });
});

// ---------------------------------------------------------------- subida de medios
const upload = multer({
  storage: multer.diskStorage({
    destination: MEDIA_DIR,
    filename: (req, file, cb) => cb(null, `upload-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 2 * 1024 * 1024 * 1024 },
});

function safeName(original) {
  const ext = path.extname(original).toLowerCase();
  const base = path.basename(original, ext).replace(/[^\w\-(). ]+/g, '').trim().replace(/\s+/g, '_');
  return (base || 'medio') + ext;
}

app.post('/api/media/upload', upload.single('file'), asyncH(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'falta el archivo (campo «file»)' });
  const tmp = req.file.path;
  try {
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (!MEDIA_EXT.has(ext)) {
      await fsp.unlink(tmp).catch(() => {});
      return res.status(400).json({ error: `formato no admitido: ${ext || 'sin extensión'}` });
    }
    const sha256 = await new Promise((resolve, reject) => {
      const h = crypto.createHash('sha256');
      fs.createReadStream(tmp).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
    });
    let name = safeName(req.file.originalname);
    let n = 1;
    while (fs.existsSync(path.join(MEDIA_DIR, name))) {
      n++;
      name = `${path.basename(name, ext)}-${n}${ext}`;
    }
    await fsp.rename(tmp, path.join(MEDIA_DIR, name));
    const mime = MIME_BY_EXT[ext] || 'application/octet-stream';
    db.prepare('INSERT INTO media (name, sha256, bytes, mime, uploaded_at) VALUES (?, ?, ?, ?, ?)')
      .run(name, sha256, req.file.size, mime, Date.now());
    addLog('panel', `subido «${name}» (${(req.file.size / 1048576).toFixed(1)} MB, ${sha256.slice(0, 12)}…)`);
    broadcastToPanels({ type: 'media' });
    res.json({ ok: true, name, sha256, bytes: req.file.size, url: mediaUrl(name) });
  } catch (e) {
    await fsp.unlink(tmp).catch(() => {});
    throw e;
  }
}));

app.delete('/api/media/:name', asyncH(async (req, res) => {
  const name = path.basename(String(req.params.name));
  const row = db.prepare('SELECT * FROM media WHERE name = ?').get(name);
  if (!row) return res.status(404).json({ error: 'el medio no existe' });
  db.prepare('DELETE FROM media WHERE name = ?').run(name);
  await fsp.unlink(path.join(MEDIA_DIR, name)).catch(() => {});
  addLog('panel', `eliminado «${name}»`);
  broadcastToPanels({ type: 'media' });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- emisión y comandos
function playlistOf(names) {
  const list = names.map((n) => {
    const m = db.prepare('SELECT * FROM media WHERE name = ?').get(String(n));
    if (!m) return null;
    return { name: m.name, url: mediaUrl(m.name), hash: m.sha256, type: mediaTypeOf(m.name) };
  });
  const bad = names.filter((_, i) => !list[i]);
  return { list: list.filter(Boolean), bad };
}

/** Valida el payload de una acción; devuelve { extra } o { error }. */
function extrasFor(action, body) {
  const extra = {};
  if (action === 'PLAY_LOOP') {
    const names = (Array.isArray(body.playlist) ? body.playlist : []).map(String);
    if (!names.length) return { error: 'PLAY_LOOP necesita una lista de medios' };
    const { list, bad } = playlistOf(names);
    if (bad.length) return { error: `medios desconocidos: ${bad.join(', ')}` };
    extra.playlist = list;
  } else if (action === 'LAUNCH_APP') {
    const pkg = String(body.pkg || '').trim();
    if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/.test(pkg)) {
      return { error: 'LAUNCH_APP necesita un «pkg» tipo com.vendor.app' };
    }
    extra.pkg = pkg;
  } else if (action === 'VOLUME') {
    const op = String(body.op || '').trim();
    if (!VOLUME_OPS.has(op)) return { error: 'VOLUME necesita op: up, down, mute, unmute o set' };
    extra.op = op;
    if (op === 'set') {
      const v = Number(body.value);
      if (!Number.isInteger(v) || v < 0 || v > 100) return { error: 'VOLUME «set» pide un porcentaje entero de 0 a 100' };
      extra.value = v;
    }
    if (op === 'up' || op === 'down') {
      const n = Number(body.steps ?? 1);
      if (!Number.isInteger(n) || n < 1 || n > 25) return { error: 'los pasos de VOLUME van de 1 a 25' };
      extra.steps = n;
    }
  } else if (action === 'KIOSCO') {
    // Sin «on» se sobreentiende sujetar; «on:false» es la orden de soltar el TV.
    if (body.on !== undefined && typeof body.on !== 'boolean') {
      return { error: 'KIOSCO necesita «on» verdadero o falso' };
    }
    extra.on = body.on !== false;
  }
  return { extra };
}

app.post('/api/screens/broadcast', (req, res) => {
  const action = String(req.body.action || 'PLAY_LOOP');
  if (!ACTIONS.has(action)) return res.status(400).json({ error: `acción desconocida: ${action || 'vacía'}` });
  const { extra, error } = extrasFor(action, req.body);
  if (error) return res.status(400).json({ error });
  const want = Array.isArray(req.body.targets) && req.body.targets.length ? new Set(req.body.targets.map(String)) : null;
  const targets = [...tvs.values()].filter((t) => (!want || want.has(t.deviceId)) && t.ws.readyState === 1);
  if (!targets.length) return res.status(200).json({ ok: false, sent: 0, error: 'ninguna pantalla conectada' });
  let sent = 0;
  for (const tv of targets) if (deliver(tv, action, extra)) sent++;
  const piezas = extra.playlist ? ` (${extra.playlist.length} piezas)` : '';
  addLog('panel', `${action} ${piezas} a ${sent} pantalla${sent === 1 ? '' : 's'}`);
  res.json({ ok: sent > 0, sent });
});

app.post('/api/screens/:id/command', (req, res) => {
  const action = String(req.body.action || '');
  if (!ACTIONS.has(action)) return res.status(400).json({ error: `acción desconocida: ${action || 'vacía'}` });
  const { extra, error } = extrasFor(action, req.body);
  if (error) return res.status(400).json({ error });
  const tv = tvs.get(String(req.params.id));
  if (!tv) return res.status(404).json({ error: 'pantalla no registrada' });
  if (tv.ws.readyState !== 1) return res.status(200).json({ ok: false, error: 'pantalla desconectada' });
  res.json({ ok: deliver(tv, action, extra) });
});

app.get('/api/logs', (req, res) => {
  const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 200));
  const logs = db.prepare('SELECT id, ts, who, text FROM logs ORDER BY id DESC LIMIT ?').all(limit).reverse();
  res.json({ logs });
});

app.use('/media', express.static(MEDIA_DIR, { etag: true, maxAge: '1h', immutable: false }));
app.use(express.static(PUBLIC_DIR, { etag: true }));
app.use((req, res) => res.status(404).json({ error: 'ruta desconocida' }));

// ---------------------------------------------------------------- servidor HTTP + WS
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: WS_PATH });

function tvOf(ws) {
  for (const tv of tvs.values()) if (tv.ws === ws) return tv;
  return null;
}

wss.on('connection', (ws, req) => {
  if (req.headers['x-kiosk-secret'] === HUB_SECRET) {
    let tv = null;
    const helloTimeout = setTimeout(() => {
      if (!tv) { try { ws.close(4001, 'sin hello'); } catch {} }
    }, 5000);

    ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (!tv) {
        if (m.type === 'hello' && typeof m.deviceId === 'string' && m.deviceId) {
          tv = {
            ws, deviceId: m.deviceId, name: String(m.name || m.deviceId),
            model: String(m.model || ''), ip: cleanIp(req.socket.remoteAddress), lastSeen: Date.now(),
          };
          clearTimeout(helloTimeout);
          tvs.set(tv.deviceId, tv);
          const now = Date.now();
          db.prepare(`INSERT INTO screens (device_id, name, model, ip, connected, last_seen, first_seen)
            VALUES (?, ?, ?, ?, 1, ?, ?)
            ON CONFLICT(device_id) DO UPDATE SET name = excluded.name, model = excluded.model,
              ip = excluded.ip, connected = 1, last_seen = excluded.last_seen`)
            .run(tv.deviceId, tv.name, tv.model, tv.ip, now, now);
          addLog('hub', `conectada «${tv.name}» (${tv.ip})`);
          ws.send(JSON.stringify({ type: 'registered', ok: true, heartbeatMs: HEARTBEAT_MS }));
          pushScreens();
        } else {
          try { ws.close(4002, 'hello inválido'); } catch {}
        }
        return;
      }
      tv.lastSeen = Date.now();
      if (m.type === 'heartbeat' || m.type === 'state') {
        db.prepare('UPDATE screens SET connected = 1, last_seen = ? WHERE device_id = ?').run(tv.lastSeen, tv.deviceId);
        if (typeof m.foregroundApp === 'string') db.prepare('UPDATE screens SET foreground_app = ? WHERE device_id = ?').run(m.foregroundApp, tv.deviceId);
        // El TV manda null cuando ya no hay pieza en curso (STOP): hay que limpiar, no ignorar.
        if (typeof m.currentHash === 'string' || m.currentHash === null) {
          db.prepare('UPDATE screens SET current_hash = ? WHERE device_id = ?')
            .run(m.currentHash === null ? '' : m.currentHash, tv.deviceId);
        }
        const vol = volumeOf(m.volume);
        if (vol) db.prepare('UPDATE screens SET volume = ? WHERE device_id = ?').run(JSON.stringify(vol), tv.deviceId);
        // El kiosco sujetado lo manda siempre el TV: si el panel lo pidió pero el TV no pudo
        // (sin permiso de superposición), el botón tiene que reflejar la realidad.
        if (typeof m.kioskHold === 'boolean') {
          db.prepare('UPDATE screens SET kiosk_hold = ? WHERE device_id = ?').run(m.kioskHold ? 1 : 0, tv.deviceId);
        }
        // «state» es el heartbeat que manda el TV justo después de un comando de control:
        // el panel lo espera, así que solo este empuja la lista.
        if (m.type === 'state') pushScreens();
      } else if (m.type === 'shot' && m.id && typeof m.data === 'string') {
        const p = shotPath(tv.deviceId);
        const buf = Buffer.from(m.data, 'base64');
        const esJpg = p && buf.length > 4 && buf.length <= MAX_SHOT_BYTES && buf[0] === 0xff && buf[1] === 0xd8;
        if (!esJpg) {
          addLog('hub', `captura de «${tv.name}» descartada: no es un JPEG de menos de ${Math.round(MAX_SHOT_BYTES / 1048576)} MB`);
        } else {
          fsp.writeFile(p, buf).then(() => {
            db.prepare('UPDATE screens SET shot_at = ? WHERE device_id = ?').run(Date.now(), tv.deviceId);
            addLog('hub', `captura de «${tv.name}» (${Math.round(buf.length / 1024)} KB)`);
            pushScreens();
          }).catch((e) => addLog('hub', `no se pudo guardar la captura de «${tv.name}»: ${e.message}`));
        }
      } else if (m.type === 'playback') {
        // El TV avisa de una pieza que no pintó (error del reproductor o atasco sin error).
        // El estado sigue con la emisión en marcha, así que sin esta vía el fallo no se ve.
        const hash = typeof m.currentHash === 'string' ? m.currentHash : '';
        const motivo = String(m.message || 'sin detalle').slice(0, 200);
        addLog('hub', `✘ «${tv.name}»: no se reprodujo ${hash ? `${hash.slice(0, 8)}…` : 'la pieza'} (${motivo})`);
      } else if (m.type === 'ack' && m.id) {
        const p = pending.get(m.id);
        if (p) {
          pending.delete(m.id);
          const nota = typeof m.message === 'string' && m.message ? ` (${m.message})` : '';
          addLog('hub', m.ok ? `✔ «${p.name}»: ${p.action}${nota}` : `✘ «${p.name}»: ${p.action} (${m.message || 'fallo'})`);
          // el panel también lo recibe suelto: algunos comandos (una captura que no llegó)
          // solo se pueden explicar aquí, no esperando un fichero que no va a aparecer.
          broadcastToPanels({
            type: 'ack', screenId: p.deviceId, action: p.action,
            ok: !!m.ok, message: typeof m.message === 'string' ? m.message : '',
          });
        }
      } else if (m.type === 'apps' && m.id && Array.isArray(m.apps)) {
        db.prepare('UPDATE screens SET apps = ? WHERE device_id = ?').run(JSON.stringify(m.apps), tv.deviceId);
        addLog('hub', `apps de «${tv.name}»: ${m.apps.map((a) => a.label || a.pkg).join(', ') || 'ninguna'}`);
        pushScreens();
      }
    });

    ws.on('pong', () => { if (tv) tv.lastSeen = Date.now(); });
    ws.on('close', () => {
      if (!tv) return;
      tvs.delete(tv.deviceId);
      db.prepare('UPDATE screens SET connected = 0, last_seen = ? WHERE device_id = ?').run(Date.now(), tv.deviceId);
      addLog('hub', `desconectada «${tv.name}»`);
      pushScreens();
    });
    ws.on('error', () => {});
  } else {
    if (!hasSession(req)) { try { ws.close(4003, 'sin sesión'); } catch {} return; }
    panels.add(ws);
    ws.send(JSON.stringify({ type: 'screens', screens: screenRows() }));
    ws.on('close', () => panels.delete(ws));
    ws.on('error', () => panels.delete(ws));
  }
});

const heartbeatTimer = setInterval(() => {
  const now = Date.now();
  for (const tv of [...tvs.values()]) {
    if (tv.ws.readyState === 1) {
      try { tv.ws.ping(); } catch {}
      if (now - tv.lastSeen > OFFLINE_MS) {
        addLog('hub', `«${tv.name}» no contesta (${Math.round((now - tv.lastSeen) / 1000)}s sin señal), fuera`);
        try { tv.ws.terminate(); } catch {}
      }
    }
  }
}, HEARTBEAT_MS);
heartbeatTimer.unref();

// ---------------------------------------------------------------- descubrimiento UDP
const udp = dgram.createSocket('udp4');
udp.on('message', (msg, rinfo) => {
  if (msg.toString('utf8').trim() !== 'KC_DISCOVER') return;
  const reply = JSON.stringify({ type: 'kioskcast-hub', name: os.hostname(), host: HUB_IP, httpPort: PORT, wsPath: WS_PATH, secret: HUB_SECRET });
  udp.send(reply, rinfo.port, rinfo.address);
});
udp.on('error', (e) => addLog('hub', `UDP ${UDP_PORT}: ${e.code || e.message}`));
udp.bind(UDP_PORT, () => {
  const a = udp.address();
  addLog('hub', `descubrimiento UDP en ${a.port}`);
});

// ---------------------------------------------------------------- arranque y cierre
server.listen(PORT, () => {
  console.log('──────────────────────────────────────────────────');
  console.log('  KioskCast Hub');
  console.log(`  Portal:  http://${HUB_IP}:${PORT}`);
  console.log(`  WebSocket: ws://${HUB_IP}:${PORT}${WS_PATH}`);
  console.log(`  Descubrimiento UDP: puerto ${UDP_PORT}`);
  console.log(`  Medios:  ${MEDIA_DIR}`);
  console.log(`  Secreto (handshake TV): ${HUB_SECRET}`);
  console.log(`  Contraseña del portal: ${AUTH ? 'definida' : 'FALTA — ejecuta «node server.js --set-password»'}`);
  console.log('──────────────────────────────────────────────────');
  addLog('hub', `hub arrancado en ${HUB_IP}:${PORT} (udp ${UDP_PORT})`);
});

function shutdown() {
  addLog('hub', 'hub detenido');
  clearInterval(heartbeatTimer);
  try { udp.close(); } catch {}
  try { wss.close(); } catch {}
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
