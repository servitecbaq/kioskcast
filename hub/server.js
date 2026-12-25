// KioskCast Hub — servidor único: REST + WebSocket + UDP discovery + SQLite + estáticos.
// Piezas: Express (panel/API), ws (canal con los TV y eventos al panel), better-sqlite3
// (estado), multer (subida de medios con SHA-256) y dgram (descubrimiento UDP en 8422).
// Copyright (C) 2026 Servitecbaq (David Fragozo). Software libre bajo la GNU General
// Public License v3 o, a su elección, versión posterior — ver LICENSE y NOTICE.
// Se distribuye SIN NINGUNA GARANTÍA.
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
import { analizarArchivo, textoAnalisis } from './analizar-medio.js';
import { obtenerFfmpeg, recodificar, objetivoDe } from './recodificar.js';
import * as adbctl from './adb.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const PUBLIC_DIR = path.join(ROOT, 'public');
const MEDIA_DIR = path.join(PUBLIC_DIR, 'media');
const SHOTS_DIR = path.join(DATA_DIR, 'shots');
const TMP_DIR = path.join(DATA_DIR, 'uploads');
const APK_DIR = path.join(DATA_DIR, 'apk');
const BIN_DIR = path.join(ROOT, 'bin');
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
const NIVEL_ADMIN = 'admin';
const NIVEL_USUARIO = 'usuario';
const NOMBRES_OK = /^[a-z0-9][a-z0-9._-]{1,31}$/;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });
fs.mkdirSync(SHOTS_DIR, { recursive: true });
fs.mkdirSync(APK_DIR, { recursive: true });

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
function hashPassword(password, saltHex) {
  return crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64).toString('hex');
}

function askPassword(rl, q) {
  return new Promise((resolve) => {
    rl.question(q, (a) => { rl.output.write('\n'); resolve(a); });
    rl._writeToOutput = (s) => { if (s === q) rl.output.write(s); };
  });
}

/** Sal nueva por contraseña y su hash scrypt de 64 bytes; es la única forma de fabricarlos. */
function nuevaCredencial(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: hashPassword(password, salt) };
}

/** Reserva para el instalador. La cuenta que de verdad abre el portal vive en SQLite. */
function escribirAuth(user, cred) {
  fs.writeFileSync(AUTH_FILE, JSON.stringify({ user, salt: cred.salt, hash: cred.hash, updated: Date.now() }, null, 2) + '\n');
}

/**
 * Las cuentas viven en SQLite; auth.json queda como estaba (lo lee el instalador y sirve de
 * arranque la primera vez). Este es el único sitio donde se crea el esquema de cuentas, para
 * que lo usen igual el servicio y el comando de consola.
 */
const SQL_CUENTAS = `
  CREATE TABLE IF NOT EXISTS users (
    user TEXT PRIMARY KEY,
    salt TEXT NOT NULL,
    hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'usuario',
    gestionar INTEGER NOT NULL DEFAULT 0,
    activo INTEGER NOT NULL DEFAULT 1,
    creado INTEGER NOT NULL DEFAULT 0,
    ultimo_acceso INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS permisos (
    user TEXT NOT NULL,
    screen TEXT NOT NULL,
    nivel TEXT NOT NULL DEFAULT 'usar',
    PRIMARY KEY (user, screen)
  );
`;
function prepararCuentas(bd) {
  bd.exec(SQL_CUENTAS);
  if (bd.prepare('SELECT COUNT(*) AS n FROM users').get().n) return;
  const heredada = loadAuth();
  if (heredada) {
    bd.prepare(`INSERT INTO users (user, salt, hash, role, gestionar, activo, creado)
      VALUES (?, ?, ?, 'admin', 1, 1, ?)`).run(String(heredada.user).toLowerCase(), heredada.salt, heredada.hash, Date.now());
  }
}

/**
 * El CLI (que corre sin el servidor levantado) abre su propia conexión puntual y deja la
 * cuenta lista: actualiza el password si el usuario ya existe y, si no, lo crea. El primero
 * que hay en un hub nuevo entra como administrador, porque si no nadie podría crear a los
 * demás.
 */
function fijarCuenta(user, salt, hash) {
  const bd = new Database(DB_FILE);
  try {
    bd.pragma('busy_timeout = 4000');
    prepararCuentas(bd);
    if (bd.prepare('UPDATE users SET salt = ?, hash = ? WHERE user = ?').run(salt, hash, user).changes) return 'actualizada';
    const rol = bd.prepare('SELECT COUNT(*) AS n FROM users').get().n ? NIVEL_USUARIO : NIVEL_ADMIN;
    bd.prepare(`INSERT INTO users (user, salt, hash, role, gestionar, activo, creado)
      VALUES (?, ?, ?, ?, 1, 1, ?)`).run(user, salt, hash, rol, Date.now());
    return rol === NIVEL_ADMIN ? 'creada como administrador' : 'creada';
  } finally { bd.close(); }
}

/**
 * Lo que hacen iguales las dos vías de consola. El orden importa: primero la cuenta en SQLite
 * y después la reserva en auth.json, porque al revés `prepararCuentas()` migra el auth.json
 * recién escrito y el comando anuncia «actualizada» una cuenta que se acaba de crear.
 */
function cuentaDeConsola(user, password) {
  const nombre = String(user || '').trim().toLowerCase();
  if (!NOMBRES_OK.test(nombre)) {
    return { error: 'el usuario admite 2 a 32 caracteres: minúsculas, números, punto, guion bajo o medio' };
  }
  if (String(password || '').length < 6) {
    return { error: 'la contraseña necesita al menos 6 caracteres' };
  }
  const cred = nuevaCredencial(password);
  const how = fijarCuenta(nombre, cred.salt, cred.hash);
  escribirAuth(nombre, cred);
  return { nombre, how };
}

if (process.argv.includes('--set-password')) {
  const i = process.argv.indexOf('--set-password');
  const arg = process.argv[i + 1];
  const user = ((arg && !arg.startsWith('-')) ? arg : 'servitecbaq').trim().toLowerCase();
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
  const r = cuentaDeConsola(user, password);
  if (r.error) { console.log(r.error); process.exit(1); }
  console.log(`Contraseña del portal ${r.how} para «${r.nombre}» (la cuenta vive en hub\\data\\kioskcast.db, auth.json queda de reserva; nada en claro).`);
  process.exit(0);
}

/**
 * Sin consola, para el instalador: `node server.js --init-auth "<usuario>" "<contraseña>"`.
 * Escribe la cuenta en data/kioskcast.db y deja el secreto de las APK en data/hub-secret.json (se
 * crea al cargar el módulo), sale con 0 si todo fue bien y con 2 si le falta un argumento o la
 * contraseña es corta — el instalador se basa en eso para avisar.
 * En lugar de la contraseña se puede poner `-` (se lee por stdin) o `@ruta` (se lee de ese
 * archivo, primera línea). Las dos vías sirven para lo mismo: que el secreto no viaje escrito en
 * la línea de procesos de Windows, donde lo leería cualquiera con un Get-CimInstance.
 */
if (process.argv.includes('--init-auth')) {
  const i = process.argv.indexOf('--init-auth');
  const user = String(process.argv[i + 1] ?? '').trim().toLowerCase();
  let password = process.argv[i + 2];
  const falla = (mensaje) => { console.error(`init-auth: ${mensaje}`); process.exit(2); };
  if (!user) falla('falta el usuario. Uso: node server.js --init-auth "<usuario>" "<contraseña>"');
  if (password === undefined) falla('falta la contraseña.');
  const primeraLinea = (texto) => String(texto).replace(/^﻿/, '').split(/\r?\n/)[0];
  if (password === '-') {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    password = primeraLinea(Buffer.concat(chunks).toString('utf8'));
  } else if (password.startsWith('@')) {
    const ruta = password.slice(1);
    let crudo;
    try { crudo = fs.readFileSync(ruta, 'utf8'); } catch { falla(`no se puede leer el archivo de la contraseña: ${ruta}`); }
    password = primeraLinea(crudo);
    try { fs.rmSync(ruta, { force: true }); } catch { /* lo borra el instalador al terminar */ }
  } else {
    password = String(password);
  }
  if (password.length < 6) falla('la contraseña necesita al menos 6 caracteres.');
  const r = cuentaDeConsola(user, password);
  if (r.error) falla(r.error);
  console.log(`Portal listo para «${r.nombre}» (cuenta ${r.how}): ${path.relative(ROOT, DB_FILE)} y ${path.relative(ROOT, SECRET_FILE)}.`);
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

/**
 * La cookie sólo da derecho a un nombre; los permisos se leen en cada petición, así que
 * retirar una concesión o desactivar una cuenta corta de raíz lo que puede hacer abierta
 * por muy válida que siga la sesión.
 */
function usuarioDePeticion(req) {
  const token = sessionTokenOf(req.headers.cookie);
  if (!token) return null;
  const s = sessions.get(token);
  if (!s || Date.now() > s.expires) { if (s) sessions.delete(token); return null; }
  const u = cuentaActiva(s.user);
  if (!u) { sessions.delete(token); return null; }
  return u;
}

// ---------------------------------------------------------------- IP local en la LAN
// Se calcula en cada uso. Un arranque antes de que DHCP reparta dirección no debe dejar al
// hub anunciado 127.0.0.1 de por vida: esa dirección se escribe en el `hub_host` de todas
// las pantallas que pregunten por UDP y deja el kiosco sin hub hasta que alguien la borre.
function ipsLan() {
  const out = [];
  for (const lista of Object.values(os.networkInterfaces())) {
    for (const a of lista || []) {
      const ip = cleanIp(a.address);
      const esV4 = a.family === 'IPv4' || (a.family === 'IPv6' && ip.includes('.'));
      // link-local (169.254) y loopback no sirven para que otro equipo te llame
      if (!esV4 || a.internal || /^127\./.test(ip) || /^169\.254\./.test(ip)) continue;
      out.push(ip);
    }
  }
  return out;
}

/** `desde`: IP del que pregunta; si hay una interfaz en su mismo /24, esa es la que ve. */
function ipLan(desde) {
  const ips = ipsLan();
  if (!ips.length) return null;
  if (desde) {
    const d = cleanIp(desde);
    const prefijo = (x) => x.split('.').slice(0, 3).join('.');
    const misma = ips.find((x) => prefijo(x) === prefijo(d));
    if (misma) return misma;
  }
  const pick = (re) => ips.find((a) => re.test(a));
  return pick(/^192\.168\./) || pick(/^10\./) || pick(/^172\.(1[6-9]|2\d|3[01])\./) || ips[0];
}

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
    paused INTEGER DEFAULT 0,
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
  CREATE TABLE IF NOT EXISTS adb_devices (
    serie TEXT PRIMARY KEY,
    etiqueta TEXT DEFAULT '',
    descubierto INTEGER DEFAULT 0,
    ultimo_ok INTEGER DEFAULT 0,
    android TEXT DEFAULT '',
    modelo TEXT DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS apk_files (
    name TEXT PRIMARY KEY,
    sha256 TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    subido_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ajustes (
    clave TEXT PRIMARY KEY,
    valor TEXT NOT NULL
  );
`);
db.prepare('UPDATE screens SET connected = 0').run();
if (db.prepare(`SELECT 1 FROM pragma_table_info('playlists') WHERE name = 'duration'`).get()) {
  db.exec('ALTER TABLE playlists DROP COLUMN duration');
}
// El análisis del vídeo (resolución, tasa, perfil/nivel y su veredicto) llegó después de la
// primera tabla de medios: en una base de datos ya creada hay que añadir las columnas.
for (const [col, def] of [['video_info', "TEXT DEFAULT ''"], ['veredicto', "TEXT DEFAULT ''"]]) {
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('media') WHERE name = ?`).get(col)) {
    db.exec(`ALTER TABLE media ADD COLUMN ${col} ${def}`);
  }
}
// bases de datos de versiones anteriores: estas columnas llegaron con el control remoto
for (const [col, decl] of [
  ['volume', "TEXT DEFAULT ''"],
  ['shot_at', 'INTEGER DEFAULT 0'],
  ['kiosk_hold', 'INTEGER DEFAULT 0'],
  // La ubicación se escribe al enlazar y, desde entonces, es el nombre de la pantalla.
  ['location', "TEXT DEFAULT ''"],
  // El ⏸ es un interruptor: sin saber si ya está en pausa el panel no puede anunciar qué hace
  // el siguiente pulsado, y una pantalla con la APK vieja simplemente no lo manda.
  ['paused', 'INTEGER DEFAULT 0'],
]) {
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('screens') WHERE name = ?`).get(col)) {
    db.exec(`ALTER TABLE screens ADD COLUMN ${col} ${decl}`);
  }
}
// La lista de bajas duró una versión: ahora una pantalla se borra de verdad y, para volver,
// hace falta su código de enlace. Se quita la tabla para que no quede ningún veto suelto.
db.exec('DROP TABLE IF EXISTS retired');

// ---------------------------------------------------------------- enlace de pantallas nuevas
//
// El secreto de la casa abre la puerta del WebSocket, pero no debe dar acceso al panel: si no,
// borrar un TV duraría hasta que volviera a anunciarse y él solo se metería de nuevo. Con el
// enlace, una pantalla desconocida se queda esperando hasta que el administrador escribe en el
// panel el código de cuatro dígitos que el propio TV está mostrando. El código lo genera la app
// del TV y caduca a los quince minutos; al caducar saca otro sin tocar nada.
const ENLACE_MS = 15 * 60 * 1000;
const ENLACE_INTENTOS = 8;
/** deviceId -> { ws, deviceId, name, model, ip, hubHost, code, desde, caduca } */
const pendientes = new Map();
/** token de sesión -> { fallos, desde } — cuarentena para que nadie pruebe los 10.000 códigos */
const intentosEnlace = new Map();

/**
 * La ubicación entra escrita por el administrador y sale como nombre de la pantalla: se deja tal
 * cual salvo los saltos de línea (el panel la pinta en una sola) y 40 caracteres, que es lo que
 * cabe legible en la tarjeta.
 */
function normalizaUbicacion(valor) {
  return String(valor || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 40);
}

function filasPendientes() {
  const ahora = Date.now();
  return [...pendientes.values()]
    .filter((p) => p.ws.readyState === 1)
    .map((p) => ({
      device_id: p.deviceId, name: p.name, model: p.model, ip: p.ip,
      desde: p.desde, caduca: p.caduca, minutos: Math.max(0, Math.round((p.caduca - ahora) / 60000)),
    }))
    .sort((a, b) => a.desde - b.desde);
}

// ---------------------------------------------------------------- cuentas del portal
//
// Un «usuario» normal no ve más pantallas que las concedidas, y el nivel «ver» no deja
// emitir: sólo sigue el estado. La biblioteca de medios se comparte, pero subirla, borrarla
// o recodificarla pide el marcado «gestionar» (lo tiene el admin por defecto).
prepararCuentas(db);

const qCuenta = db.prepare('SELECT user, salt, hash, role, gestionar, activo FROM users WHERE user = ?');
const qFicha = db.prepare('SELECT user, role, gestionar, activo, creado, ultimo_acceso FROM users WHERE user = ?');
const qLista = db.prepare('SELECT user, role, gestionar, activo, creado, ultimo_acceso FROM users ORDER BY user');
const qNivel = db.prepare('SELECT nivel FROM permisos WHERE user = ? AND screen = ?');
const qPermisosDe = db.prepare('SELECT screen, nivel FROM permisos WHERE user = ?');
const insCuenta = db.prepare(`INSERT INTO users (user, salt, hash, role, gestionar, activo, creado)
  VALUES (?, ?, ?, ?, ?, 1, ?)`);
const upPass = db.prepare('UPDATE users SET salt = ?, hash = ? WHERE user = ?');
const upFlags = db.prepare('UPDATE users SET role = ?, gestionar = ?, activo = ? WHERE user = ?');
const upUltimo = db.prepare('UPDATE users SET ultimo_acceso = ? WHERE user = ?');
const delCuenta = db.prepare('DELETE FROM users WHERE user = ?');
const delPermisos = db.prepare('DELETE FROM permisos WHERE user = ?');
const insPermiso = db.prepare('INSERT OR REPLACE INTO permisos (user, screen, nivel) VALUES (?, ?, ?)');

/** Sin salt ni hash: lo que viaja por la API y lo que se compara con una petición. */
function cuentaActiva(nombre) {
  const u = qFicha.get(String(nombre || '').toLowerCase());
  if (!u || !u.activo) return null;
  return { user: u.user, role: u.role, gestionar: u.gestionar === 1, creado: u.creado, ultimoAcceso: u.ultimo_acceso };
}

/** «admin» puede con todo; el resto sólo con las pantallas que tengan fila en permisos. */
function nivelDe(usuario, deviceId) {
  if (!usuario) return null;
  if (usuario.role === NIVEL_ADMIN) return 'usar';
  const r = qNivel.get(usuario.user, String(deviceId));
  return r ? r.nivel : null;
}
const puedeVer = (u, id) => !!nivelDe(u, id);
const puedeUsar = (u, id) => nivelDe(u, id) === 'usar';
const puedeGestionar = (u) => !!u && (u.role === NIVEL_ADMIN || u.gestionar);
const esAdmin = (u) => !!u && u.role === NIVEL_ADMIN;

/** Tarjetas que le tocan a esta cuenta: las suyas, cada una con su nivel. */
function pantallasPara(usuario, filas) {
  const todas = filas || screenRows();
  if (esAdmin(usuario)) return todas.map((s) => ({ ...s, nivel: 'usar' }));
  return todas.filter((s) => puedeVer(usuario, s.id)).map((s) => ({ ...s, nivel: nivelDe(usuario, s.id) }));
}

/** Sacar a una cuenta de sus sesiones y de sus WebSocket de panel. */
function cerrarSesiones(nombre, exceptoToken) {
  for (const [token, s] of sessions) {
    if (s.user === nombre && token !== exceptoToken) sessions.delete(token);
  }
  for (const ws of panels.keys()) {
    // La sesión que se conserva (la suya propia al cambiar contraseña) no se le corta:
    // si no, el portal se va al acceso con la cookie buena y parece que se ha caído.
    if (ws.kcUser === nombre && ws.kcToken !== exceptoToken) { try { ws.close(4003, 'sesión cerrada'); } catch {} }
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
const panels = new Map();   // WebSocket del panel -> nombre de la cuenta
let cmdSeq = 0;
const pending = new Map();  // id -> { deviceId, name, action, at }

/**
 * Cada cuenta recibe sólo lo que le compete: el admin ve todo; el resto, sus tarjetas y los
 * avisos de esas pantallas. El registro del hub es del admin porque nombra todas las
 * instalaciones, incluidas las que un usuario no debe saber que existen.
 */
function mensajePara(usuario, msg) {
  if (!usuario) return null;
  switch (msg.type) {
    // También el admin pasa por aquí: sus tarjetas llevan `nivel: 'usar'`, que es lo que
    // el panel lee para pintar los mandos. Devolverlas crudas le dejaría sin botones.
    case 'screens': return {
      ...msg,
      screens: pantallasPara(usuario, msg.screens),
      pendientes: esAdmin(usuario) ? filasPendientes() : [],
    };
    case 'ack': return puedeVer(usuario, msg.screenId) ? msg : null;
    case 'log': return esAdmin(usuario) ? msg : null;
    // El montaje por ADB nombra aparatos e IP de la red: eso sólo lo ve quien manda la casa.
    case 'adb': case 'adb_apks': return esAdmin(usuario) ? msg : null;
    default: return msg;   // media y media_index: la biblioteca es compartida
  }
}

function broadcastToPanels(msg) {
  for (const ws of panels.keys()) {
    if (ws.readyState !== ws.OPEN) continue;
    const u = cuentaActiva(ws.kcUser);
    if (!u) continue;
    const propio = mensajePara(u, msg);
    if (propio) ws.send(JSON.stringify(propio));
  }
}

function screenRows() {
  const inGroup = new Map();
  for (const g of db.prepare('SELECT name, members FROM groups ORDER BY name').all()) {
    for (const id of JSON.parse(g.members || '[]')) {
      if (!inGroup.has(id)) inGroup.set(id, []);
      inGroup.get(id).push(g.name);
    }
  }
  return db.prepare(`SELECT * FROM screens
    ORDER BY CASE WHEN location <> '' THEN location ELSE name END, device_id`).all().map((r) => {
    const ubicacion = normalizaUbicacion(r.location);
    const aparato = r.name || r.device_id;
    return {
      id: r.device_id,
      // La ubicación manda: es como el administrador llama a la pantalla. Sin ella, el nombre
      // que se pone el propio TV (suele ser el modelo).
      name: ubicacion || aparato,
      aparato,
      ubicacion,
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
      paused: r.paused === 1,
      groups: inGroup.get(r.device_id) || [],
    };
  });
}

function pushScreens() {
  broadcastToPanels({ type: 'screens', screens: screenRows() });
}

/**
 * Índice de medios: las huellas que hoy existen en el hub. Se manda a cada pantalla al
 * conectar y cada vez que la lista cambia (subida, borrado, arranque). Sin esto, un vídeo
 * borrado se queda de por vida en la caché del aparato y reaparece en cuanto una emisión
 * nueva no llega a arrancar: la pantalla sigue sonando con lo que ya no está.
 */
function pushMediaIndex() {
  const hashes = db.prepare('SELECT sha256 FROM media').all().map((r) => r.sha256);
  for (const tv of tvs.values()) {
    if (tv.ws.readyState === 1) {
      try { tv.ws.send(JSON.stringify({ type: 'media_index', hashes })); } catch {}
    }
  }
  broadcastToPanels({ type: 'media_index', hashes });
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

/**
 * URL de un medio. Lleva la huella en la query a propósito: el nombre se puede volver a
 * usar (se libera al borrar), y sin el `?v=` cualquier caché —la del navegador del panel,
 * la de un WebView— serviría el vídeo viejo que ya no existe durante una hora.
 * Con la huella en la URL, cada contenido es una dirección distinta y se puede caching
 * permanente.
 */
function mediaPath(m) {
  // `sha256` es la columna de la base de datos; `hash` el campo de la pieza ya armada que
  // viaja por el WebSocket (deliver la reescribe por pantalla).
  return `/media/${encodeURIComponent(m.name)}?v=${m.sha256 || m.hash}`;
}

function mediaUrl(m, host) {
  return `http://${host || ipLan()}:${PORT}${mediaPath(m)}`;
}

// Las capturas de pantalla viven en data/ (no en public/): solo las ve el panel, con sesión.
function shotPath(deviceId) {
  const safe = String(deviceId).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64);
  if (!safe) return null;
  const p = path.join(SHOTS_DIR, `${safe}.jpg`);
  return path.dirname(p) === SHOTS_DIR ? p : null;
}

// ---------------------------------------------------------------- comandos hacia un TV
/**
 * Media: se reescribe la URL de cada pieza con la dirección por la que ESA pantalla ve el
 * hub (la IP local del socket). `ipLan()` es el último recurso: si el hub tiene varias
 * tarjetas o cambió de IP, una URL única para todas no cuadra con el host al
 * que la pantalla está conectada y el agente rechazaría la descarga — con la lista anterior
 * (ya borrada del hub) siguiendo en pantalla.
 */
function deliver(tv, action, extra = {}) {
  const id = `c${++cmdSeq}`;
  const payload = { ...extra };
  if (Array.isArray(payload.playlist)) {
    payload.playlist = payload.playlist.map((p) => ({ ...p, url: mediaUrl(p, tv.hubHost || ipLan()) }));
  }
  const msg = { type: 'command', id, action, ...payload };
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
  if (!db.prepare('SELECT COUNT(*) AS n FROM users').get().n) {
    return res.status(400).json({ error: 'el hub aún no tiene cuentas: ejecuta «node server.js --set-password»' });
  }
  const user = String(req.body.user || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const c = qCuenta.get(user);
  let ok = false;
  if (c && c.activo) {
    const given = Buffer.from(hashPassword(password, c.salt), 'hex');
    const expected = Buffer.from(c.hash, 'hex');
    ok = given.length === expected.length && crypto.timingSafeEqual(given, expected);
  }
  if (!ok) {
    const fresh = !f || (f.until && f.until <= Date.now());
    const n = (fresh ? 0 : f.n) + 1;
    loginFails.set(ip, { n, until: n >= MAX_LOGIN_FAILS ? Date.now() + LOGIN_LOCK_MS : 0 });
    addLog('panel', `acceso fallido desde ${ip} (${n}/${MAX_LOGIN_FAILS})`);
    return res.status(401).json({ error: 'usuario o contraseña incorrectos' });
  }
  loginFails.delete(ip);
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { user: c.user, expires: Date.now() + SESSION_TTL_MS });
  upUltimo.run(Date.now(), c.user);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.round(SESSION_TTL_MS / 1000)}`);
  addLog(c.user, 'sesión iniciada');
  res.json({ ok: true, user: c.user, role: c.role });
});

app.post('/api/logout', (req, res) => {
  const token = sessionTokenOf(req.headers.cookie);
  if (token) sessions.delete(token);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const u = usuarioDePeticion(req);
  if (!u) return res.status(401).json({ error: 'sin sesión' });
  res.json({ ok: true, user: u.user, role: u.role, gestionar: u.gestionar });
});

app.use('/api', (req, res, next) => {
  const u = usuarioDePeticion(req);
  if (!u) return res.status(401).json({ error: 'sesión requerida' });
  req.usuario = u;
  req.sessionToken = sessionTokenOf(req.headers.cookie);
  next();
});

/** Quién firma cada entrada del registro: ya no es un «panel» anónimo. */
const quien = (req) => req.usuario.user;
const soloAdmin = (req, res, next) =>
  (esAdmin(req.usuario) ? next() : res.status(403).json({ error: 'reservado al administrador del hub' }));
const soloGestion = (req, res, next) =>
  (puedeGestionar(req.usuario) ? next() : res.status(403).json({ error: 'sin permiso para gestionar el contenido' }));

app.get('/api/health', (req, res) => {
  const suyas = pantallasPara(req.usuario);
  res.json({
    ok: true, name: os.hostname(), host: ipLan(req.socket.remoteAddress), port: PORT, udpPort: UDP_PORT,
    uptime: Math.round(process.uptime()), rol: req.usuario.role,
    screens: { online: suyas.filter((s) => s.online).length, total: suyas.length },
    media: db.prepare('SELECT COUNT(*) AS n FROM media').get().n,
  });
});

app.get('/api/screens', (req, res) => res.json({
  screens: pantallasPara(req.usuario),
  pendientes: esAdmin(req.usuario) ? filasPendientes() : [],
}));

/**
 * Eliminar una pantalla: fuera la fila, sus concesiones, sus grupos y su última captura. No
 * queda lista de bajas — al anunciarse de nuevo el TV será una pantalla desconocida y tendrá
 * que volver a enlazarse con su código.
 */
app.delete('/api/screens/:id', soloAdmin, asyncH(async (req, res) => {
  const id = String(req.params.id);
  const fila = db.prepare('SELECT name, model, location FROM screens WHERE device_id = ?').get(id);
  if (!fila) return res.status(404).json({ error: 'esa pantalla no está en el hub' });
  db.prepare('DELETE FROM screens WHERE device_id = ?').run(id);
  db.prepare('DELETE FROM permisos WHERE screen = ?').run(id);
  for (const g of db.prepare('SELECT id, members FROM groups').all()) {
    const miembros = JSON.parse(g.members || '[]');
    if (!miembros.includes(id)) continue;
    db.prepare('UPDATE groups SET members = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(miembros.filter((m) => m !== id)), Date.now(), g.id);
  }
  const p = shotPath(id);
  if (p) await fsp.unlink(p).catch(() => {});
  const enEspera = pendientes.get(id);
  if (enEspera) { try { enEspera.ws.close(4006, 'enlace cancelado'); } catch {} pendientes.delete(id); }
  const tv = tvs.get(id);
  if (tv) { try { tv.ws.close(4006, 'pantalla eliminada'); } catch {} }
  addLog(quien(req), `eliminada «${normalizaUbicacion(fila.location) || fila.name || id}» — para volver necesitará el código de enlace del TV`);
  pushScreens();
  res.json({ ok: true, pendientes: filasPendientes() });
}));

/**
 * Bautizar una pantalla que ya está dentro. La ubicación es el nombre que se ve en la tarjeta,
 * en los grupos y en el Registro; vaciarla devuelve el mando al nombre que se pone el propio TV.
 * Se puede cambiar sin dar de baja el televisor, que es lo que no exige volver a leer su código.
 */
app.patch('/api/screens/:id', soloAdmin, asyncH(async (req, res) => {
  const id = String(req.params.id);
  const fila = db.prepare('SELECT name, location FROM screens WHERE device_id = ?').get(id);
  if (!fila) return res.status(404).json({ error: 'esa pantalla no está en el hub' });
  const antes = normalizaUbicacion(fila.location);
  const ahora = normalizaUbicacion(req.body?.location);
  if (ahora === antes) return res.json({ ok: true, name: ahora || fila.name, location: ahora, aparato: fila.name });
  db.prepare('UPDATE screens SET location = ? WHERE device_id = ?').run(ahora, id);
  const tv = tvs.get(id);
  if (tv) tv.location = ahora;
  addLog(quien(req), `«${antes || fila.name}» pasa a llamarse «${ahora || fila.name}»` +
    (ahora ? '' : ' — otra vez por el nombre del aparato'));
  pushScreens();
  res.json({ ok: true, name: ahora || fila.name, location: ahora, aparato: fila.name });
}));

/** Las pantallas que están llamando a la puerta con un código puesto en pantalla. */
app.get('/api/enlace', soloAdmin, (req, res) => res.json({ pendientes: filasPendientes() }));

/**
 * Enlazar: el código lo escribe quien tiene el TV delante, y ésa es toda la prueba de que la
 * pantalla es suya. Si dos aparatos reclaman el mismo número no se enrola ninguno: el admin
 * reinicia la app del que sobre y el TV saca otro código.
 */
app.post('/api/enlace', soloAdmin, (req, res) => {
  const code = String(req.body.code || '').replace(/\D/g, '');
  if (code.length !== 4) return res.status(400).json({ error: 'el código son 4 dígitos' });
  const ahora = Date.now();
  const intentos = intentosEnlace.get(req.sessionToken) || { fallos: 0, desde: ahora };
  if (intentos.fallos >= ENLACE_INTENTOS && ahora - intentos.desde < ENLACE_MS) {
    const esperan = Math.ceil((ENLACE_MS - (ahora - intentos.desde)) / 60000);
    return res.status(429).json({ error: `demasiados códigos mal; vuelve a probar en ${esperan} min` });
  }
  const vivas = [...pendientes.values()].filter((p) => p.code === code && p.caduca > ahora && p.ws.readyState === 1);
  if (!vivas.length) {
    intentos.fallos++;
    intentosEnlace.set(req.sessionToken, intentos);
    addLog(quien(req), 'código de enlace mal escrito: ninguna pantalla espera con ese número');
    return res.status(400).json({ error: 'ninguna pantalla espera con ese código; mira el TV otra vez, el código cambia cada 15 min' });
  }
  if (vivas.length > 1) {
    addLog(quien(req), `dos pantallas reclaman el mismo código de enlace (${vivas.map((v) => v.name).join(', ')})`);
    return res.status(409).json({ error: `dos pantallas reclaman el mismo código (${vivas.map((v) => v.name).join(', ')}); reinicia la app de una de ellas` });
  }
  pendientes.delete(vivas[0].deviceId);
  intentosEnlace.delete(req.sessionToken);
  // La ubicación se escribe aquí, de paso, porque es el momento en que quien tiene el hub
  // delante sabe qué pantalla es cuál. Después el TV seguirá anunciando su nombre de fábrica
  // en cada hello: la ubicación no se pisa, ésa pasa a ser cómo se llama la pantalla.
  vivas[0].location = normalizaUbicacion(req.body.location);
  asentarPantalla(vivas[0]);
  const nombre = vivas[0].location || vivas[0].name;
  addLog(quien(req), `enlazada «${nombre}» (${vivas[0].ip})` +
    (vivas[0].location ? ` — el aparato se anuncia como «${vivas[0].name}»` : ''));
  res.json({ ok: true, name: nombre, aparato: vivas[0].name, location: vivas[0].location, pendientes: filasPendientes() });
});

// Última captura de una pantalla. Sólo si esta cuenta la ve.
app.get('/api/shot/:id', asyncH(async (req, res) => {
  const p = shotPath(req.params.id);
  if (!p) return res.status(400).json({ error: 'identificador de pantalla inválido' });
  if (!puedeVer(req.usuario, req.params.id)) return res.status(403).json({ error: 'esa pantalla no es tuya' });
  const jpg = await fsp.readFile(p).catch(() => null);
  if (!jpg) return res.status(404).json({ error: 'esa pantalla aún no ha enviado ninguna captura' });
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.type('image/jpeg').send(jpg);
}));

app.get('/api/media', (req, res) => {
  const media = db.prepare('SELECT * FROM media ORDER BY name').all().map((m) => {
    const j = recodificaciones.get(m.name);
    return {
      name: m.name, sha256: m.sha256, bytes: m.bytes, type: mediaTypeOf(m.name), uploadedAt: m.uploaded_at,
      video: fichaDe(m),
      recodiendo: j && vivo(j) ? { estado: j.estado, progreso: j.progreso, mensaje: j.mensaje } : null,
      recode_error: j && j.estado === 'error' ? j.mensaje : null,
    };
  });
  res.json({ media });
});

app.get('/api/playlists', (req, res) => {
  const lists = db.prepare('SELECT * FROM playlists ORDER BY name').all().map((p) => ({
    id: p.id, name: p.name, items: JSON.parse(p.items), updatedAt: p.updated_at,
  }));
  res.json({ playlists: lists });
});

app.post('/api/playlists', soloGestion, (req, res) => {
  const name = String(req.body.name || '').trim();
  const items = (Array.isArray(req.body.items) ? req.body.items : []).map(String);
  if (!name) return res.status(400).json({ error: 'la lista necesita nombre' });
  if (!items.length) return res.status(400).json({ error: 'la lista está vacía' });
  const missing = items.filter((n) => !hasMedia.get(n));
  if (missing.length) return res.status(400).json({ error: `medios desconocidos: ${missing.join(', ')}` });
  insPlaylist.run(name, JSON.stringify(items), Date.now());
  addLog(quien(req), `lista «${name}» guardada (${items.length} piezas)`);
  res.json({ ok: true });
});

app.delete('/api/playlists/:id', soloGestion, (req, res) => {
  const r = db.prepare('DELETE FROM playlists WHERE id = ?').run(Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'la lista no existe' });
  addLog(quien(req), 'lista eliminada');
  res.json({ ok: true });
});

// ---------------------------------------------------------------- grupos de pantallas
// Un grupo se muestra entero al admin; a los demás sólo con las pantallas que pueden usar,
// y desaparece si ninguna de las suyas está en él.
app.get('/api/groups', (req, res) => {
  const groups = db.prepare('SELECT * FROM groups ORDER BY name').all().map((g) => {
    const miembros = JSON.parse(g.members || '[]');
    return {
      id: g.id, name: g.name, updatedAt: g.updated_at,
      members: esAdmin(req.usuario) ? miembros : miembros.filter((id) => puedeUsar(req.usuario, id)),
    };
  }).filter((g) => g.members.length);
  res.json({ groups });
});

app.post('/api/groups', soloAdmin, (req, res) => {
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
  addLog(quien(req), `grupo «${name}» con ${members.length} pantalla(s)`);
  pushScreens();
  res.json({ ok: true });
});

app.delete('/api/groups/:id', soloAdmin, (req, res) => {
  const r = db.prepare('DELETE FROM groups WHERE id = ?').run(Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'el grupo no existe' });
  addLog(quien(req), 'grupo eliminado');
  pushScreens();
  res.json({ ok: true });
});

// ---------------------------------------------------------------- subida de medios
// El archivo subido cae primero en data\uploads, no en public\media: mientras multer lo
// escribe aún, una carpeta pública enseñaría mitades de vídeo por su URL.
const upload = multer({
  storage: multer.diskStorage({
    destination: TMP_DIR,
    filename: (req, file, cb) => cb(null, `upload-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 2 * 1024 * 1024 * 1024 },
});

function safeName(original) {
  const ext = path.extname(original).toLowerCase();
  const base = path.basename(original, ext).replace(/[^\w\-(). ]+/g, '').trim().replace(/\s+/g, '_');
  return (base || 'medio') + ext;
}

const getMedia = db.prepare('SELECT * FROM media WHERE name = ?');
const insMedia = db.prepare('INSERT INTO media (name, sha256, bytes, mime, uploaded_at) VALUES (?, ?, ?, ?, ?)');
const hasMedia = db.prepare('SELECT 1 FROM media WHERE name = ?');
const setVideoInfo = db.prepare('UPDATE media SET video_info = ?, veredicto = ? WHERE name = ?');
const insPlaylist = db.prepare(`INSERT INTO playlists (name, items, updated_at) VALUES (?, ?, ?)
  ON CONFLICT(name) DO UPDATE SET items = excluded.items, updated_at = excluded.updated_at`);

/**
 * Nombre libre: hay que mirarlo dos veces, en disco Y en la base de datos. Al borrar un
 * medio su nombre queda libre otra vez, y si sólo se mira el disco la nueva subida hereda
 * la URL de la vieja — con caché HTTP de por medio, las pantallas seguirían viendo lo que
 * ya no está.
 */
function freeName(original, ext) {
  const limpio = safeName(original);
  let name = limpio;
  let n = 1;
  while (getMedia.get(name) || fs.existsSync(path.join(MEDIA_DIR, name))) {
    n++;
    name = `${path.basename(limpio, ext)}-${n}${ext}`;
  }
  return name;
}

/**
 * Ficha del vídeo leída del propio contenedor: `video_info` guarda el JSON con resolución,
 * fps y códec, y `veredicto` si un TV Android corriente lo decodifica. Se calcula al subir,
 * así que el panel puede avisar *antes* de emitir — si no, la pantalla se queda con el
 * último cuadro del vídeo anterior y parece un fallo de caché.
 */
function fichaDe(m) {
  if (!m.video_info && !m.veredicto) return null;
  const info = m.video_info ? JSON.parse(m.video_info) : null;
  return { ...(info || {}), veredicto: m.veredicto || 'sin_analizar' };
}

async function analizarYGuardar(name) {
  if (mediaTypeOf(name) !== 'video') return null;
  const info = await analizarArchivo(path.join(MEDIA_DIR, name));
  if (!info) {
    setVideoInfo.run('', 'sin_analizar', name);
    addLog('hub', `«${name}»: el contenedor no se entiende (¿MP4 truncado u otro formato?)`);
    return null;
  }
  setVideoInfo.run(JSON.stringify(info), info.veredicto, name);
  if (info.veredicto !== 'ok') addLog('hub', `«${name}» no apto para un TV corriente: ${textoAnalisis(info)}`);
  return info;
}

// La guarda va antes de multer: si la cuenta no puede gestionar contenido, el archivo ni se
// escribe en data\uploads.
app.post('/api/media/upload', soloGestion, upload.single('file'), asyncH(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'falta el archivo (campo «file»)' });
  const tmp = req.file.path;
  try {
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (!MEDIA_EXT.has(ext)) {
      await fsp.unlink(tmp).catch(() => {});
      return res.status(400).json({ error: `formato no admitido: ${ext || 'sin extensión'}` });
    }
    const sha256 = await sha256De(tmp);
    // Reservar el nombre en la tabla antes de mover el archivo: dos subidas simultáneas
    // nunca pueden quedarse con el mismo nombre, y si el rename falla se deshace la fila.
    const name = freeName(req.file.originalname, ext);
    const mime = MIME_BY_EXT[ext] || 'application/octet-stream';
    insMedia.run(name, sha256, req.file.size, mime, Date.now());
    try {
      await fsp.rename(tmp, path.join(MEDIA_DIR, name));
    } catch (e) {
      db.prepare('DELETE FROM media WHERE name = ?').run(name);
      throw e;
    }
    addLog(quien(req), `subido «${name}» (${(req.file.size / 1048576).toFixed(1)} MB, ${sha256.slice(0, 12)}…)`);
    const video = await analizarYGuardar(name);
    broadcastToPanels({ type: 'media' });
    pushMediaIndex();
    res.json({
      ok: true, name, sha256, bytes: req.file.size,
      url: mediaUrl({ name, sha256 }, ipLan(req.socket.remoteAddress)), path: mediaPath({ name, sha256 }),
      video, aviso: video && video.veredicto !== 'ok' ? textoAnalisis(video) : null,
    });
  } catch (e) {
    await fsp.unlink(tmp).catch(() => {});
    throw e;
  }
}));

const updPlaylistItems = db.prepare('UPDATE playlists SET items = ?, updated_at = ? WHERE id = ?');

/**
 * Borra un medio de la base de datos, del disco y de todas las listas que lo apuntaban. Una
 * lista que sigue apuntando a un medio ido reventaba la emisión entera con «medios
 * desconocidos», y las que se quedan vacías no sirven para nada: fuera también.
 */
function borrarMedio(name) {
  db.prepare('DELETE FROM media WHERE name = ?').run(name);
  let fueraDe = 0;
  for (const p of db.prepare('SELECT id, items FROM playlists').all()) {
    const items = JSON.parse(p.items || '[]');
    if (!items.includes(name)) continue;
    fueraDe++;
    const keep = items.filter((n) => n !== name);
    if (keep.length) updPlaylistItems.run(JSON.stringify(keep), Date.now(), p.id);
    else db.prepare('DELETE FROM playlists WHERE id = ?').run(p.id);
  }
  return fueraDe;
}

app.delete('/api/media/:name', soloGestion, asyncH(async (req, res) => {
  const name = path.basename(String(req.params.name));
  const row = getMedia.get(name);
  if (!row) return res.status(404).json({ error: 'el medio no existe' });
  const fueraDe = borrarMedio(name);
  await fsp.unlink(path.join(MEDIA_DIR, name)).catch(() => {});
  addLog(quien(req), `eliminado «${name}»${fueraDe ? ` (quitado de ${fueraDe} lista(s))` : ''}`);
  // Sin esto la pantalla sigue guardando el vídeo borrado en su caché hasta el próximo
  // registro: la poda se guía por el índice, y el índice solo cambia si lo mandamos.
  pushMediaIndex();
  broadcastToPanels({ type: 'media' });
  res.json({ ok: true, quitadoDeListas: fueraDe });
}));

// ---------------------------------------------------------------- recodificar vídeos
/**
 * Trabajos de recodificación en memoria (se pierden al reiniciar el hub, igual que las
 * sesiones). El panel los consulta para pintar la barra; un mismo vídeo no puede estar
 * procesándose dos veces.
 */
const recodificaciones = new Map();
const VIVO = new Set(['preparando', 'descargando ffmpeg', 'recodificando', 'ajustando']);
const vivo = (j) => VIVO.has(j.estado);

app.get('/api/recodificaciones', (req, res) => {
  res.json({ trabajos: [...recodificaciones.values()].sort((a, b) => b.creado - a.creado) });
});

app.post('/api/media/:name/recodificar', soloGestion, asyncH(async (req, res) => {
  const name = path.basename(String(req.params.name));
  const row = getMedia.get(name);
  if (!row) return res.status(404).json({ error: 'el medio no existe' });
  if (mediaTypeOf(name) !== 'video') return res.status(400).json({ error: 'sólo se recodifican vídeos' });
  const anterior = recodificaciones.get(name);
  if (anterior && vivo(anterior)) return res.status(409).json({ error: 'esa pieza ya se está recodificando' });

  const ficha = fichaDe(row) || {};
  const obj = objetivoDe(ficha);
  const alto = Math.min(Number(req.body?.alto) || obj.alto, 2160);
  const fps = Math.min(Number(req.body?.fps) || obj.fps, 60);
  const trabajo = {
    origen: name, destino: null, estado: 'preparando', progreso: 0,
    mensaje: `objetivo ${alto}p${fps ? `@${fps}` : ''}`, alto, fps, creado: Date.now(),
  };
  recodificaciones.set(name, trabajo);
  res.json({ ok: true, trabajo });
  recodificarMedio(name, trabajo).catch((e) => {
    trabajo.estado = 'error';
    trabajo.mensaje = e.message;
    addLog('hub', `recodificar «${name}» falló: ${e.message}`);
    broadcastToPanels({ type: 'media' });
  });
}));

async function recodificarMedio(name, trabajo) {
  const src = path.join(MEDIA_DIR, name);
  const row = getMedia.get(name);
  if (!row || !fs.existsSync(src)) throw new Error(`«${name}» ya no está en el hub`);
  const ext = path.extname(name);
  const base = path.basename(name, ext);

  trabajo.estado = 'preparando';
  trabajo.mensaje = 'buscando ffmpeg';
  const ff = await obtenerFfmpeg(BIN_DIR, (p, leido, total) => {
    trabajo.estado = 'descargando ffmpeg';
    trabajo.progreso = p;
    trabajo.mensaje = total
      ? `descargando ffmpeg ${(leido / 1048576).toFixed(0)}/${(total / 1048576).toFixed(0)} MB`
      : 'descargando ffmpeg';
  });
  if (ff.origen === 'descargado') addLog('hub', `ffmpeg descargado en ${BIN_DIR} (${ff.version})`);

  const tmp = path.join(TMP_DIR, `recode-${crypto.randomBytes(8).toString('hex')}${ext}`);
  const fichaVieja = fichaDe(row) || {};
  trabajo.estado = 'recodificando';
  trabajo.progreso = 0;
  trabajo.mensaje = `recodificando a ${trabajo.alto}p${trabajo.fps ? `@${trabajo.fps}` : ''}`;
  try {
    const bytes = await recodificar({
      ffmpeg: ff.ruta, src, dst: tmp,
      alto: trabajo.alto, fps: trabajo.fps, duracion: fichaVieja.duracion,
      alProgreso: (p) => { trabajo.estado = 'recodificando'; trabajo.progreso = p; },
    });

    trabajo.estado = 'ajustando';
    const sha256 = await sha256De(tmp);
    // La extensión va dentro del nombre: sin ella la pieza se registraría como 'other', el
    // analizador la ignoraría y el TV no sabría que es vídeo.
    const destino = freeName(`${base}-${trabajo.alto}p${ext}`, ext);
    const mime = MIME_BY_EXT[path.extname(destino).toLowerCase()] || 'video/mp4';
    // Misma reserva que en la subida: la fila va antes del rename y si el rename falla se
    // deshace, para que dos piezas no puedan heredar nunca la misma URL cachée.
    insMedia.run(destino, sha256, bytes, mime, Date.now());
    try {
      await fsp.rename(tmp, path.join(MEDIA_DIR, destino));
    } catch (e) {
      db.prepare('DELETE FROM media WHERE name = ?').run(destino);
      throw e;
    }
    const nueva = await analizarYGuardar(destino);
    if (nueva && nueva.veredicto !== 'ok') {
      addLog('hub', `«${destino}» sigue sin ser apta tras recodificar: ${textoAnalisis(nueva)}`);
    }

    // Las listas que emitían la pieza vieja pasan a emitir la nueva, en la misma posición.
    let cambiadas = 0;
    for (const p of db.prepare('SELECT id, items FROM playlists').all()) {
      const items = JSON.parse(p.items || '[]');
      if (!items.includes(name)) continue;
      updPlaylistItems.run(JSON.stringify(items.map((n) => (n === name ? destino : n))), Date.now(), p.id);
      cambiadas++;
    }
    borrarMedio(name);
    await fsp.unlink(src).catch(() => {});

    trabajo.estado = 'hecho';
    trabajo.destino = destino;
    trabajo.progreso = 1;
    trabajo.mensaje = `${base} → ${destino} (${(bytes / 1048576).toFixed(1)} MB)`
      + (cambiadas ? `, ${cambiadas} lista(s) actualizadas` : '');
    addLog('hub', `recodificado «${name}» → «${destino}» (${(bytes / 1048576).toFixed(1)} MB`
      + `${cambiadas ? `, recolocada en ${cambiadas} lista(s)` : ''})`);
    broadcastToPanels({ type: 'media' });
    pushMediaIndex();
  } finally {
    await fsp.rm(tmp, { force: true }).catch(() => {});
  }
}

async function sha256De(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

// ---------------------------------------------------------------- emisión y comandos
/**
 * Resuelve nombres de lista -> piezas. null = el medio no está en la base de datos;
 * undefined = está en la base de datos pero el fichero ya no está en disco (el hub se
 * quedó con una fila hueca, p.e. porque alguien borró el archivo a mano).
 */
function playlistOf(names) {
  const resueltas = names.map((n) => {
    const m = getMedia.get(String(n));
    if (!m) return null;
    if (!fs.existsSync(path.join(MEDIA_DIR, m.name))) return undefined;
    return { name: m.name, url: mediaUrl(m), path: mediaPath(m), hash: m.sha256, type: mediaTypeOf(m.name) };
  });
  return {
    list: resueltas.filter((x) => x),
    desconocidos: names.filter((_, i) => resueltas[i] === null),
    sinFichero: names.filter((_, i) => resueltas[i] === undefined),
  };
}

/** Valida el payload de una acción; devuelve { extra } o { error }. */
function extrasFor(action, body) {
  const extra = {};
  if (action === 'PLAY_LOOP') {
    const names = (Array.isArray(body.playlist) ? body.playlist : []).map(String);
    if (!names.length) return { error: 'PLAY_LOOP necesita una lista de medios' };
    const { list, desconocidos, sinFichero } = playlistOf(names);
    if (desconocidos.length) return { error: `medios desconocidos: ${desconocidos.join(', ')}` };
    if (sinFichero.length) return { error: `sin fichero en el hub: ${sinFichero.join(', ')}` };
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
  // Sin permiso de emisión ni una sola de las pedidas, se para; si son algunas, se emite a
  // las suyas y se avisa de las que se quedaron fuera.
  const sinPermiso = want ? [...want].filter((id) => !puedeUsar(req.usuario, id)) : [];
  if (want && sinPermiso.length === want.size) {
    return res.status(403).json({ error: 'no tienes permiso de emisión en esas pantallas' });
  }
  const targets = [...tvs.values()].filter((t) => puedeUsar(req.usuario, t.deviceId)
    && (!want || (want.has(t.deviceId) && !sinPermiso.includes(t.deviceId))) && t.ws.readyState === 1);
  if (!targets.length) return res.status(200).json({ ok: false, sent: 0, omitidas: sinPermiso.length, error: 'ninguna pantalla conectada' });
  let sent = 0;
  for (const tv of targets) if (deliver(tv, action, extra)) sent++;
  const piezas = extra.playlist ? ` (${extra.playlist.length} piezas)` : '';
  const fuera = sinPermiso.length ? `, ${sinPermiso.length} sin permiso` : '';
  addLog(quien(req), `${action} ${piezas} a ${sent} pantalla${sent === 1 ? '' : 's'}${fuera}`);
  res.json({ ok: sent > 0, sent, omitidas: sinPermiso.length });
});

app.post('/api/screens/:id/command', (req, res) => {
  const action = String(req.body.action || '');
  if (!ACTIONS.has(action)) return res.status(400).json({ error: `acción desconocida: ${action || 'vacía'}` });
  const { extra, error } = extrasFor(action, req.body);
  if (error) return res.status(400).json({ error });
  const id = String(req.params.id);
  if (!puedeUsar(req.usuario, id)) return res.status(403).json({ error: 'no tienes permiso de emisión en esa pantalla' });
  const tv = tvs.get(id);
  if (!tv) return res.status(404).json({ error: 'pantalla no registrada' });
  if (tv.ws.readyState !== 1) return res.status(200).json({ ok: false, error: 'pantalla desconectada' });
  res.json({ ok: deliver(tv, action, extra) });
});

// El registro nombra todas las instalaciones del local: es cosa del administrador.
app.get('/api/logs', soloAdmin, (req, res) => {
  const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 200));
  const logs = db.prepare('SELECT id, ts, who, text FROM logs ORDER BY id DESC LIMIT ?').all(limit).reverse();
  res.json({ logs });
});

// ---------------------------------------------------------------- montaje por ADB
/**
 * Control por ADB de las pantallas con el modo desarrollador activado. Sirve para lo que hoy se
 * hace a mano desde un terminal: ver qué TV hay en la red aunque todavía no tengan nada
 * instalado, montar la pantalla (APK + los dos permisos que Android no pide + arranque), soltar
 * el kiosco cuando se queda colgado y chapar lo que hay en pantalla aunque el agente no conteste.
 *
 * Está APAGADO hasta que el administrador lo enciende en el panel, porque encenderlo arranca un
 * servidor adb en el PC del hub y la primera vez baja ~12 MB de platform-tools de Google (igual
 * que ffmpeg: nada empaquetado). El hub no compone órdenes a partir de texto: `hub/adb.js` llama
 * a `spawn` con listas de argumentos fijas y valida cada dirección, así que lo que se escribe en
 * el panel no puede acabar siendo un comando del sistema.
 */
const ADB_PUERTO = 5555;
const qAdbAll = db.prepare('SELECT * FROM adb_devices ORDER BY ultimo_ok DESC, descubierto DESC, serie');
const qAdbGet = db.prepare('SELECT * FROM adb_devices WHERE serie = ?');
const qAdbIns = db.prepare('INSERT INTO adb_devices (serie, etiqueta, descubierto, ultimo_ok, android, modelo) VALUES (?, ?, ?, ?, ?, ?)');
const qAdbUpd = db.prepare('UPDATE adb_devices SET etiqueta = ?, descubierto = ?, ultimo_ok = ?, android = ?, modelo = ? WHERE serie = ?');
const qAdbDel = db.prepare('DELETE FROM adb_devices WHERE serie = ?');
const qApkAll = db.prepare('SELECT * FROM apk_files ORDER BY subido_at DESC');
const qApkGet = db.prepare('SELECT * FROM apk_files WHERE name = ?');
const qApkIns = db.prepare('INSERT INTO apk_files (name, sha256, bytes, subido_at) VALUES (?, ?, ?, ?)');
const qApkDel = db.prepare('DELETE FROM apk_files WHERE name = ?');
const qAjusteGet = db.prepare('SELECT valor FROM ajustes WHERE clave = ?');
const qAjusteSet = db.prepare('INSERT INTO ajustes (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor');

const ajuste = (clave, porDefecto = '') => (qAjusteGet.get(clave)?.valor ?? porDefecto);
/** El bloqueo por variable de entorno manda: sirve para dejar la función fuera de una casa. */
const adbActivo = () => process.env.KIOSKCAST_ADB !== '0' && ajuste('adb', '0') === '1';

/** clave de tarea ('binario', 'escanear' o 'montar:<serie>') -> tarea en curso */
const adbTareas = new Map();

function emitirAdb(evento) {
  broadcastToPanels({ type: 'adb', ...evento });
}

function abrirTarea(clave, serie, estado, mensaje) {
  const tarea = { clave, serie, estado, mensaje, desde: Date.now() };
  adbTareas.set(clave, tarea);
  emitirAdb({ evento: 'tarea', tarea });
  return tarea;
}

function cerrarTarea(clave, ok, detalle) {
  const tarea = adbTareas.get(clave);
  adbTareas.delete(clave);
  emitirAdb({ evento: 'fin', clave, serie: tarea?.serie || '', ok, detalle: String(detalle || '').slice(0, 400) });
}

/** Los avisos de `adb.js` ya están en español y son para el operario: se enseñan tal cual. */
const adbH = (fn) => (req, res) => fn(req, res).catch((e) => {
  addLog(quien(req), `adb: ${String(e.message || e).slice(0, 300)}`);
  res.status(422).json({ error: String(e.message || 'el control por ADB falló').slice(0, 400) });
});

const adbEncendido = (req, res, next) => (adbActivo()
  ? next()
  : res.status(409).json({ error: 'el control por ADB está apagado; enciéndelo en la tarjeta «Montaje por ADB»' }));

function anotarDispositivo(serie, datos = {}) {
  const antes = qAdbGet.get(serie) || { etiqueta: '', descubierto: 0, ultimo_ok: 0, android: '', modelo: '' };
  const fila = {
    serie,
    etiqueta: datos.etiqueta !== undefined ? normalizaUbicacion(datos.etiqueta) : antes.etiqueta,
    descubierto: datos.descubierto || antes.descubierto || Date.now(),
    ultimo_ok: datos.ultimoOk || antes.ultimo_ok,
    android: datos.android || antes.android,
    modelo: datos.modelo || antes.modelo,
  };
  if (qAdbGet.get(serie)) qAdbUpd.run(fila.etiqueta, fila.descubierto, fila.ultimo_ok, fila.android, fila.modelo, serie);
  else qAdbIns.run(serie, fila.etiqueta, fila.descubierto, fila.ultimo_ok, fila.android, fila.modelo);
  return fila;
}

/** ¿Esta dirección ADB es una pantalla ya registrada? Se cruza por la IP del socket. */
function pantallaDeSerie(serie) {
  const host = String(serie).split(':')[0];
  const fila = db.prepare('SELECT device_id, name, location, ip FROM screens WHERE ip = ?').get(host);
  if (!fila) return null;
  return { id: fila.device_id, nombre: normalizaUbicacion(fila.location) || fila.name || fila.device_id };
}

/** Lista + estado vivo de adb. Va directo a las tarjetas de la pestaña, no por broadcast. */
async function enviarAdbCompleto(solo) {
  const destinatarios = [];
  for (const ws of panels.keys()) {
    if (ws.readyState !== 1) continue;
    const u = cuentaActiva(ws.kcUser);
    if (u && esAdmin(u)) destinatarios.push(ws);
  }
  if (solo) { if (!destinatarios.includes(solo)) return; destinatarios.length = 0; destinatarios.push(solo); }
  if (!destinatarios.length) return;
  const msg = JSON.stringify({
    type: 'adb', evento: 'completo', ...estadoCompletoAdb(), dispositivos: await listaAdb(),
  });
  for (const ws of destinatarios) { try { ws.send(msg); } catch {} }
}

async function listaAdb() {
  let vivos = [];
  if (adbctl.estadoDelBinario()) {
    try { vivos = await adbctl.dispositivos(BIN_DIR); } catch { /* sin binario: se responde lo guardado */ }
  }
  const porSerie = new Map(vivos.map((d) => [d.serie, d]));
  return qAdbAll.all().map((r) => {
    const vivo = porSerie.get(r.serie);
    return {
      serie: r.serie,
      etiqueta: r.etiqueta,
      descubierto: r.descubierto,
      ultimoOk: r.ultimo_ok,
      android: r.android,
      modelo: (vivo && vivo.modelo) || r.modelo,
      // 'sin conexion' es lo que hay que enseñar cuando adb no lista el aparato: no es un error.
      estado: vivo ? vivo.estado : 'sin conexion',
      pantalla: pantallaDeSerie(r.serie),
    };
  });
}

function estadoCompletoAdb() {
  return {
    habilitado: adbActivo(),
    binario: adbctl.estadoDelBinario(),
    subredes: adbctl.subredesLocales(),
    puerto: ADB_PUERTO,
    apks: qApkAll.all().map((a) => ({ ...a, version: (String(a.name).match(/\d+\.\d+(?:\.\d+)?/) || [])[0] || '' })),
    tareas: [...adbTareas.values()],
  };
}

/** Ruta de la APK a instalar: la pedida por nombre, o la última subida si no se nombra. */
function apkElegida(nombre) {
  const fila = nombre ? qApkGet.get(path.basename(String(nombre))) : qApkAll.get();
  if (!fila) return null;
  const ruta = path.join(APK_DIR, fila.name);
  return fs.existsSync(ruta) ? { ...fila, ruta } : null;
}

app.post('/api/adb/habilitar', soloAdmin, (req, res) => {
  const on = req.body.on !== false;
  qAjusteSet.run('adb', on ? '1' : '0');
  addLog(quien(req), on ? 'control por ADB encendido' : 'control por ADB apagado');
  res.json({ ok: true, habilitado: adbActivo() });
});

app.get('/api/adb', soloAdmin, adbH(async (req, res) => {
  if (!adbActivo()) return res.json({ ...estadoCompletoAdb(), dispositivos: [] });
  res.json({ ...estadoCompletoAdb(), dispositivos: await listaAdb() });
}));

/** Prepara el binario (buscar o bajar) antes de la primera orden: la barra lo va contando. */
app.post('/api/adb/binario', soloAdmin, adbEncendido, adbH(async (req, res) => {
  if (adbTareas.has('binario')) return res.status(409).json({ error: 'adb ya se está preparando' });
  const tarea = abrirTarea('binario', '', 'buscando', 'buscando adb');
  const quienQuien = quien(req);
  res.json({ ok: true, enCurso: true });
  try {
    const info = await adbctl.obtenerAdb(BIN_DIR, (p, leido, total) => {
      if (!total) return;
      tarea.estado = 'descargando';
      tarea.mensaje = `descargando adb ${(leido / 1048576).toFixed(0)}/${(total / 1048576).toFixed(0)} MB`;
      emitirAdb({ evento: 'tarea', tarea });
    });
    cerrarTarea('binario', true, `${info.version} (${info.origen})`);
    addLog(quienQuien, `adb listo: ${info.version} desde ${info.origen}`);
    await enviarAdbCompleto();
  } catch (e) {
    cerrarTarea('binario', false, e.message);
    throw e;
  }
}));

/** Barrido de la /24 del hub buscando puertos 5555 abiertos; lo que aparece se apunta en la lista. */
app.post('/api/adb/escanear', soloAdmin, adbEncendido, adbH(async (req, res) => {
  if (adbTareas.has('escanear')) return res.status(409).json({ error: 'el escaneo ya está en curso' });
  const tarea = abrirTarea('escanear', '', 'buscando', 'buscando pantallas en la red');
  const quienQuien = quien(req);
  res.json({ ok: true, enCurso: true });
  try {
    await adbctl.obtenerAdb(BIN_DIR);
    const hosts = await adbctl.buscarPantallas((host, n) => {
      tarea.mensaje = `buscando pantallas (${n} encontrada${n === 1 ? 's' : 's'})`;
      emitirAdb({ evento: 'tarea', tarea });
    });
    for (const host of hosts) anotarDispositivo(`${host}:${ADB_PUERTO}`, {});
    cerrarTarea('escanear', true, hosts.length
      ? `${hosts.length} pantalla(s) con depuración por red: ${hosts.join(', ')}`
      : 'ningún TV con el puerto 5555 abierto');
    addLog(quienQuien, `escaneo ADB: ${hosts.length ? hosts.join(', ') : 'ninguna pantalla con 5555 abierto'}`);
    await enviarAdbCompleto();
  } catch (e) {
    cerrarTarea('escanear', false, e.message);
    throw e;
  }
}));

app.post('/api/adb/alta', soloAdmin, adbEncendido, (req, res) => {
  const serie = adbctl.serieValida(req.body.serie);
  if (!serie) return res.status(400).json({ error: 'dirección no válida (192.168.1.55 o 192.168.1.55:5555)' });
  const fila = anotarDispositivo(serie, { etiqueta: req.body.etiqueta });
  addLog(quien(req), `pantalla apuntada para ADB: ${serie}`);
  res.json({ ok: true, fila });
});

app.post('/api/adb/baja', soloAdmin, adbEncendido, adbH(async (req, res) => {
  const serie = adbctl.serieValida(req.body.serie);
  if (!serie) return res.status(400).json({ error: 'dirección no válida' });
  if (!qAdbGet.get(serie)) return res.status(404).json({ error: 'esa pantalla no está en la lista' });
  await adbctl.desconectar(BIN_DIR, serie).catch(() => {});
  qAdbDel.run(serie);
  const p = capturaAdbPath(serie);
  if (p) await fsp.rm(p, { force: true }).catch(() => {});
  addLog(quien(req), `quitada de la lista ADB: ${serie}`);
  res.json({ ok: true });
}));

app.post('/api/adb/conectar', soloAdmin, adbEncendido, adbH(async (req, res) => {
  const serie = adbctl.serieValida(req.body.serie);
  if (!serie) return res.status(400).json({ error: 'dirección no válida' });
  await adbctl.obtenerAdb(BIN_DIR);
  const r = await adbctl.conectar(BIN_DIR, serie);
  if (r.ok) {
    anotarDispositivo(serie, { ultimoOk: Date.now() });
    addLog(quien(req), `adb conectado a ${serie}`);
  } else addLog(quien(req), `adb no pudo conectar ${serie}: ${r.error}`);
  res.json({ ok: r.ok, error: r.error, dispositivos: await listaAdb() });
}));

app.post('/api/adb/desconectar', soloAdmin, adbEncendido, adbH(async (req, res) => {
  const serie = adbctl.serieValida(req.body.serie);
  if (!serie) return res.status(400).json({ error: 'dirección no válida' });
  const r = await adbctl.desconectar(BIN_DIR, serie);
  res.json({ ...r, dispositivos: await listaAdb() });
}));

/** Android 11+: el puerto de emparejamiento es el de «depuración inalámbrica», no el 5555. */
app.post('/api/adb/emparejar', soloAdmin, adbEncendido, adbH(async (req, res) => {
  const host = String(req.body.host || '').trim();
  await adbctl.obtenerAdb(BIN_DIR);
  const r = await adbctl.emparejar(BIN_DIR, host, req.body.puerto, req.body.codigo);
  if (r.ok) {
    const serie = adbctl.serieValida(req.body.serie || `${host}:${numeroPuertoAdb(req.body.puertoAdb)}`);
    if (serie) {
      const c = await adbctl.conectar(BIN_DIR, serie);
      if (c.ok) anotarDispositivo(serie, { ultimoOk: Date.now() });
    }
    addLog(quien(req), `adb emparejado con ${host}`);
  } else addLog(quien(req), `adb rechazó el código de ${host}: ${r.error}`);
  res.json({ ...r, dispositivos: await listaAdb() });
}));

function numeroPuertoAdb(valor) {
  const n = Number(valor);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : ADB_PUERTO;
}

/** Montar = instalar la APK del hub, dar los dos permisos y arrancar. Tarda: es una tarea. */
app.post('/api/adb/montar', soloAdmin, adbEncendido, adbH(async (req, res) => {
  const serie = adbctl.serieValida(req.body.serie);
  if (!serie) return res.status(400).json({ error: 'dirección no válida' });
  const apk = apkElegida(req.body.apk);
  if (!apk) return res.status(400).json({ error: 'no hay APK en el hub: sube la release primero' });
  const clave = `montar:${serie}`;
  if (adbTareas.has(clave)) return res.status(409).json({ error: 'esa pantalla ya se está montando' });
  const quienQuien = quien(req);
  const tarea = abrirTarea(clave, serie, 'preparando', 'preparando adb');
  res.json({ ok: true, enCurso: true, apk: apk.name });
  try {
    await adbctl.obtenerAdb(BIN_DIR, (p, leido, total) => {
      if (!total) return;
      tarea.estado = 'descargando adb';
      tarea.mensaje = `descargando adb ${(leido / 1048576).toFixed(0)}/${(total / 1048576).toFixed(0)} MB`;
      emitirAdb({ evento: 'tarea', tarea });
    });
    tarea.estado = 'conectando';
    tarea.mensaje = 'conectando con el TV';
    emitirAdb({ evento: 'tarea', tarea });
    const c = await adbctl.conectar(BIN_DIR, serie);
    if (!c.ok) throw new Error(c.error || 'el TV no respondió');
    const r = await adbctl.montar(BIN_DIR, serie, apk.ruta, (frase) => {
      tarea.estado = frase.includes('instalando') ? 'instalando' : 'ajustando';
      tarea.mensaje = frase;
      emitirAdb({ evento: 'tarea', tarea });
    });
    if (!r.ok) {
      throw new Error(r.clave
        ? 'la APK del TV está firmada con otra clave: hay que desinstalar la anterior para montar ésta'
        : (r.error || 'la instalación falló'));
    }
    const info = await adbctl.informe(BIN_DIR, serie).catch(() => null);
    anotarDispositivo(serie, { ultimoOk: Date.now(), android: info?.android || '', modelo: info?.modelo || '' });
    addLog(quienQuien, `montado ${serie} con «${apk.name}»${r.aviso ? ` (aviso: ${r.aviso})` : ''}`);
    cerrarTarea(clave, true, r.aviso || 'montado: el TV debería anunciarse con su código de enlace');
    await enviarAdbCompleto();
  } catch (e) {
    addLog(quienQuien, `fallo montando ${serie}: ${String(e.message || e).slice(0, 240)}`);
    cerrarTarea(clave, false, e.message);
  }
}));

const ACCIONES_ADB = new Set(['informe', 'soltar', 'arrancar', 'permisos', 'captura']);
app.post('/api/adb/accion', soloAdmin, adbEncendido, adbH(async (req, res) => {
  const accion = String(req.body.accion || '');
  if (!ACCIONES_ADB.has(accion)) return res.status(400).json({ error: `acción de ADB desconocida: ${accion || 'vacía'}` });
  const serie = adbctl.serieValida(req.body.serie);
  if (!serie) return res.status(400).json({ error: 'dirección no válida' });
  await adbctl.obtenerAdb(BIN_DIR);
  if (accion === 'informe') {
    const r = await adbctl.informe(BIN_DIR, serie);
    if (r.ok) anotarDispositivo(serie, { ultimoOk: Date.now(), android: r.android, modelo: r.modelo });
    addLog(quien(req), `adb informe ${serie}: ${r.ok
      ? `${r.modelo || '?'} · Android ${r.android || '?'} · ${r.kioskcast ? 'KioskCast sí' : 'KioskCast no'} · ${r.appEnCurso || 'sin foco claro'}`
      : r.error}`);
    return res.json(r);
  }
  if (accion === 'soltar') {
    const r = await adbctl.soltar(BIN_DIR, serie);
    addLog(quien(req), `adb force-stop en ${serie}: ${r.ok ? 'hecho' : r.error}`);
    return res.json(r);
  }
  if (accion === 'arrancar') {
    const r = await adbctl.arrancar(BIN_DIR, serie);
    addLog(quien(req), `adb arrancar KioskCast en ${serie}: ${r.ok ? 'hecho' : (r.texto || 'no arrancó')}`);
    return res.json(r);
  }
  if (accion === 'permisos') {
    const r = await adbctl.concederPermisos(BIN_DIR, serie);
    addLog(quien(req), `adb permisos en ${serie}: ${r.ok ? 'concedidos' : (r.aviso || 'no concedidos')}`);
    return res.json(r);
  }
  const r = await adbctl.captura(BIN_DIR, serie);
  if (!r.ok) return res.json(r);
  const archivo = capturaAdbPath(serie);
  if (!archivo) return res.status(400).json({ error: 'dirección no válida' });
  await fsp.writeFile(archivo, r.png);
  res.json({ ok: true, url: `/api/adb/captura/${encodeURIComponent(serie)}?t=${Date.now()}` });
}));

/** Una orden por TV a la vez: dos consolas escribiendo en el mismo aparato se pisarían la salida. */
const consolaEnCurso = new Set();

/**
 * La consola es el sitio donde el hub deja de traducir y deja mandar. Sigue siendo adb: el texto
 * viaja como un solo argumento de `adb shell`, así que se ejecuta en el televisor y nunca en este
 * PC, y lo que se lista o se mira es lo que el administrador quiso mirar. Cada orden queda en el
 * registro con su autor y su código de salida, que es lo que hace falta cuando alguien pregunta
 * qué pasó en un TV.
 */
app.post('/api/adb/consola', soloAdmin, adbEncendido, adbH(async (req, res) => {
  const serie = adbctl.serieValida(req.body.serie);
  if (!serie) return res.status(400).json({ error: 'dirección no válida' });
  if (consolaEnCurso.has(serie)) return res.status(409).json({ error: 'ese TV aún está contestando la orden anterior' });
  const modo = req.body.modo === 'exec-out' ? 'exec-out' : 'shell';
  const segundos = Number(req.body.segundos) || 20;
  await adbctl.obtenerAdb(BIN_DIR);
  consolaEnCurso.add(serie);
  const r = await adbctl.consola(BIN_DIR, serie, String(req.body.orden || ''), {
    modo, timeoutMs: segundos * 1000,
  }).finally(() => consolaEnCurso.delete(serie));
  anotarDispositivo(serie, { ultimoOk: Date.now() });
  addLog(quien(req), `adb ${modo} ${serie}: ${String(req.body.orden || '').replace(/\s+/g, ' ').slice(0, 160)} → ${
    r.ok ? `código ${r.codigo ?? 0}${r.imagen ? `, imagen ${r.bytes} B` : ''}${r.trunco ? ', salida recortada' : ''}`
      : (r.error || 'no se pudo ejecutar')}`);
  res.json(r);
}));

/** Las fotos por ADB viven aparte: son del aparato, no de una pantalla registrada. */
function capturaAdbPath(serie) {
  const safe = String(serie).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64);
  if (!safe) return null;
  const p = path.join(SHOTS_DIR, `adb-${safe}.png`);
  return path.dirname(p) === SHOTS_DIR ? p : null;
}

app.get('/api/adb/captura/:serie', soloAdmin, asyncH(async (req, res) => {
  const p = capturaAdbPath(String(req.params.serie));
  if (!p) return res.status(400).json({ error: 'dirección no válida' });
  try {
    const buf = await fsp.readFile(p);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.end(buf);
  } catch {
    res.status(404).json({ error: 'no hay captura guardada de esa pantalla' });
  }
}));

// ---------------------------------------------------------------- APKs para el montaje
// Van a data/apk, no a public/media: una APK no es contenido de emisión y no debe servirse
// a cualquiera que acierte con el nombre.
/** Nombre libre entre las APK ya guardadas (`freeName` sólo mira la biblioteca de medios). */
function apkName(original) {
  const limpio = safeName(original);
  let name = limpio;
  let n = 1;
  while (qApkGet.get(name) || fs.existsSync(path.join(APK_DIR, name))) {
    n++;
    name = `${path.basename(limpio, '.apk')}-${n}.apk`;
  }
  return name;
}

app.post('/api/adb/apk', soloAdmin, upload.single('file'), asyncH(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'falta el archivo (campo «file»)' });
  const tmp = req.file.path;
  try {
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (ext !== '.apk') {
      await fsp.unlink(tmp).catch(() => {});
      return res.status(400).json({ error: `formato no admitido: ${ext || 'sin extensión'} (ha de ser .apk)` });
    }
    const sha256 = await sha256De(tmp);
    const name = apkName(req.file.originalname);
    qApkIns.run(name, sha256, req.file.size, Date.now());
    try {
      await fsp.rename(tmp, path.join(APK_DIR, name));
    } catch (e) {
      qApkDel.run(name);
      throw e;
    }
    addLog(quien(req), `APK subida «${name}» (${(req.file.size / 1048576).toFixed(1)} MB, ${sha256.slice(0, 12)}…)`);
    res.json({ ok: true, name, sha256, bytes: req.file.size });
  } catch (e) {
    await fsp.unlink(tmp).catch(() => {});
    throw e;
  }
}));

app.delete('/api/adb/apk/:name', soloAdmin, asyncH(async (req, res) => {
  const name = path.basename(String(req.params.name));
  if (!qApkGet.get(name)) return res.status(404).json({ error: 'esa APK no está en el hub' });
  qApkDel.run(name);
  await fsp.unlink(path.join(APK_DIR, name)).catch(() => {});
  addLog(quien(req), `APK borrada «${name}»`);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- cuentas del portal
//
// Sólo el administrador ve la lista y sólo él reparte pantallas. La contraseña nunca sale
// por la API: se escribe y ya está, y el hash no se devuelve ni al propio dueño.
const qEsUltimoAdmin = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND activo = 1");
const pantallaRegistrada = db.prepare('SELECT 1 FROM screens WHERE device_id = ?');

/** Bajar o apagar al último administrador activo dejaría el hub sin dueño: no se permite. */
function esUltimoAdminActivo(nombre) {
  const u = qFicha.get(nombre);
  return !!u && u.role === NIVEL_ADMIN && u.activo === 1 && qEsUltimoAdmin.get().n <= 1;
}

const usuarioCelula = (u, tuyo) => ({
  user: u.user, role: u.role, gestionar: u.gestionar === 1, activo: u.activo === 1,
  creado: u.creado, ultimoAcceso: u.ultimo_acceso, esTu: !!tuyo,
  pantallas: qPermisosDe.all(u.user).map((p) => ({ id: p.screen, nivel: p.nivel })),
});

app.get('/api/usuarios', soloAdmin, (req, res) => {
  res.json({ usuarios: qLista.all().map((u) => usuarioCelula(u, u.user === req.usuario.user)) });
});

app.post('/api/usuarios', soloAdmin, (req, res) => {
  const user = String(req.body.user || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!NOMBRES_OK.test(user)) {
    return res.status(400).json({ error: 'el nombre admite 2 a 32 caracteres: minúsculas, números, punto, guion bajo o medio' });
  }
  if (password.length < 6) return res.status(400).json({ error: 'la contraseña necesita al menos 6 caracteres' });
  if (qCuenta.get(user)) return res.status(409).json({ error: `ya existe el usuario «${user}»` });
  const role = req.body.role === NIVEL_ADMIN ? NIVEL_ADMIN : NIVEL_USUARIO;
  const gestionar = req.body.gestionar ? 1 : 0;
  const salt = crypto.randomBytes(16).toString('hex');
  insCuenta.run(user, salt, hashPassword(password, salt), role, gestionar, Date.now());
  addLog(quien(req), `usuario «${user}» creado como ${role}${gestionar ? ' (gestiona contenido)' : ''}`);
  res.json({ ok: true, user, role, gestionar: !!gestionar });
});

app.post('/api/usuarios/:user', soloAdmin, (req, res) => {
  const user = String(req.params.user).toLowerCase();
  const u = qFicha.get(user);
  if (!u) return res.status(404).json({ error: 'el usuario no existe' });
  const role = req.body.role === undefined ? u.role : (req.body.role === NIVEL_ADMIN ? NIVEL_ADMIN : NIVEL_USUARIO);
  const gestionar = req.body.gestionar === undefined ? u.gestionar : (req.body.gestionar ? 1 : 0);
  const activo = req.body.activo === undefined ? u.activo : (req.body.activo ? 1 : 0);
  if (u.role === NIVEL_ADMIN && (role !== NIVEL_ADMIN || !activo) && esUltimoAdminActivo(user)) {
    return res.status(400).json({ error: 'no puedes dejar el hub sin administrador' });
  }
  upFlags.run(role, gestionar, activo, user);
  if (role !== u.role || !activo) cerrarSesiones(user);   // que la nueva condición se note ya
  addLog(quien(req), `usuario «${user}»: ${role}${gestionar ? ' + contenido' : ''}${activo ? '' : ' (apagado)'}`);
  res.json({ ok: true, user, role, gestionar: !!gestionar, activo: !!activo });
});

app.post('/api/usuarios/:user/password', soloAdmin, (req, res) => {
  const user = String(req.params.user).toLowerCase();
  if (!qFicha.get(user)) return res.status(404).json({ error: 'el usuario no existe' });
  const password = String(req.body.password || '');
  if (password.length < 6) return res.status(400).json({ error: 'la contraseña necesita al menos 6 caracteres' });
  const salt = crypto.randomBytes(16).toString('hex');
  upPass.run(salt, hashPassword(password, salt), user);
  cerrarSesiones(user);
  addLog(quien(req), `contraseña cambiada para «${user}»`);
  res.json({ ok: true });
});

/** El nivel se cambia aquí, en caliente: si se retira, esa tarjeta deja de obedecer. */
app.post('/api/usuarios/:user/permisos', soloAdmin, (req, res) => {
  const user = String(req.params.user).toLowerCase();
  if (!qCuenta.get(user)) return res.status(404).json({ error: 'el usuario no existe' });
  const lista = Array.isArray(req.body.pantallas) ? req.body.pantallas : [];
  const limpia = [];
  for (const p of lista) {
    const id = String(p && p.id || '').trim();
    const nivel = p && p.nivel === 'ver' ? 'ver' : 'usar';
    if (!id) continue;
    if (!pantallaRegistrada.get(id)) return res.status(400).json({ error: `pantalla no registrada: ${id}` });
    limpia.push([id, nivel]);
  }
  db.transaction(() => {
    delPermisos.run(user);
    for (const [id, nivel] of limpia) insPermiso.run(user, id, nivel);
  })();
  pushScreens();
  addLog(quien(req), `«${user}» con ${limpia.length} pantalla(s)`);
  res.json({ ok: true, pantallas: limpia.length });
});

app.delete('/api/usuarios/:user', soloAdmin, (req, res) => {
  const user = String(req.params.user).toLowerCase();
  if (!qFicha.get(user)) return res.status(404).json({ error: 'el usuario no existe' });
  if (user === req.usuario.user) return res.status(400).json({ error: 'no puedes borrar tu propia cuenta' });
  if (esUltimoAdminActivo(user)) return res.status(400).json({ error: 'no puedes borrar al último administrador' });
  delPermisos.run(user);
  delCuenta.run(user);
  cerrarSesiones(user);
  addLog(quien(req), `usuario «${user}» eliminado`);
  res.json({ ok: true });
});

/** Cambiarse la propia contraseña no hace falta ser admin; pide la actual y cierra las demás sesiones. */
app.post('/api/cuenta/password', (req, res) => {
  const user = req.usuario.user;
  const c = qCuenta.get(user);
  const given = Buffer.from(hashPassword(String(req.body.actual || ''), c.salt), 'hex');
  const expected = Buffer.from(c.hash, 'hex');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    // 400, no 401: la sesión sigue valiendo, lo que no cuadra es el dato escrito. Con 401
    // el portal entendería que caducó y mandaría al usuario a la pantalla de acceso.
    return res.status(400).json({ error: 'la contraseña actual no es ésa' });
  }
  const nueva = String(req.body.nueva || '');
  if (nueva.length < 6) return res.status(400).json({ error: 'la contraseña nueva necesita al menos 6 caracteres' });
  const salt = crypto.randomBytes(16).toString('hex');
  upPass.run(salt, hashPassword(nueva, salt), user);
  cerrarSesiones(user, req.sessionToken);
  addLog(user, 'cambió su contraseña');
  res.json({ ok: true });
});

// La URL de un medio lleva su huella (?v=…), así que lo que hay detrás de cada dirección
// no puede cambiar nunca: se puede cachea un año entero. Sin la huella en la query (URL
// escrita a mano, agente viejo) se revalida siempre, que es lo que corta el caché de un
// navegador cuando el nombre del archivo se volvió a usar para otro vídeo.
app.use('/media', (req, res, next) => {
  const name = decodeURIComponent(path.basename(String(req.url).split('?')[0]));
  const row = getMedia.get(name);
  const fijo = row && String(req.query.v || '') === row.sha256;
  res.setHeader('Cache-Control', fijo ? 'public, max-age=31536000, immutable' : 'no-cache');
  next();
});
app.use('/media', express.static(MEDIA_DIR, { etag: true }));
app.use(express.static(PUBLIC_DIR, { etag: true }));
app.use((req, res) => res.status(404).json({ error: 'ruta desconocida' }));

// ---------------------------------------------------------------- servidor HTTP + WS
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: WS_PATH });

function tvOf(ws) {
  for (const tv of tvs.values()) if (tv.ws === ws) return tv;
  return null;
}

/** Lo mismo para las que están pendientes de enlace: el socket es suyo aunque aún no tenga fila. */
function pendienteDeWs(ws) {
  for (const p of pendientes.values()) if (p.ws === ws) return p;
  return null;
}

/**
 * Un TV ya conocido ocupa su socket: fila en `screens`, alta en `tvs` y `registered`. Lo usa el
 * `hello` del reconectar y el enlace que acaba de aprobar el administrador.
 */
function asentarPantalla(tv) {
  tvs.set(tv.deviceId, tv);
  const now = Date.now();
  db.prepare(`INSERT INTO screens (device_id, name, model, ip, connected, last_seen, first_seen, location)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?)
    ON CONFLICT(device_id) DO UPDATE SET name = excluded.name, model = excluded.model,
      ip = excluded.ip, connected = 1, last_seen = excluded.last_seen,
      location = CASE WHEN excluded.location <> '' THEN excluded.location ELSE screens.location END`)
    .run(tv.deviceId, tv.name, tv.model, tv.ip, now, now, normalizaUbicacion(tv.location));
  const fila = db.prepare('SELECT location FROM screens WHERE device_id = ?').get(tv.deviceId);
  tv.location = normalizaUbicacion(fila && fila.location);
  addLog('hub', `conectada «${tv.location || tv.name}» (${tv.ip})`);
  try { tv.ws.send(JSON.stringify({ type: 'registered', ok: true, heartbeatMs: HEARTBEAT_MS })); } catch {}
  pushScreens();
  pushMediaIndex();   // para que suelte lo que borramos mientras estaba desconectada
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
      // El enlace lo aprueba el panel, que va por su propia conexión: para cuando llega la
      // respuesta del hub, esta pantalla ya está de alta y este socket es suyo. Sin recogerla
      // aquí, el primer heartbeat se tomaría por un hello y se cortaría con 4002.
      if (!tv) tv = tvOf(ws);
      if (!tv) {
        if (m.type === 'hello' && typeof m.deviceId === 'string' && m.deviceId) {
          const datos = {
            ws, deviceId: m.deviceId, name: String(m.name || m.deviceId),
            model: String(m.model || ''), ip: cleanIp(req.socket.remoteAddress), lastSeen: Date.now(),
            // Dirección por la que este TV nos está viendo: la interfaz local del socket.
            hubHost: cleanIp(req.socket.localAddress),
          };
          const conocida = db.prepare('SELECT 1 FROM screens WHERE device_id = ?').get(m.deviceId);
          if (conocida) {
            clearTimeout(helloTimeout);
            pendientes.delete(m.deviceId);
            tv = datos;
            asentarPantalla(tv);
            return;
          }
          // Pantalla desconocida — nueva o eliminada: no entra sola. Se queda en la lista de
          // pendientes con el código que ella misma genera, y sólo sale de ahí cuando el
          // administrador lo escribe en el panel.
          const code = String(m.pairCode || '').replace(/\D/g, '');
          if (code.length !== 4) {
            clearTimeout(helloTimeout);
            addLog('hub', `«${datos.name}» se anuncia sin código de enlace`);
            try { ws.close(4006, 'falta el código de enlace'); } catch {}
            return;
          }
          clearTimeout(helloTimeout);
          const antes = pendientes.get(m.deviceId);
          const ahora = Date.now();
          pendientes.set(m.deviceId, {
            ...datos, code, desde: antes ? antes.desde : ahora, caduca: ahora + ENLACE_MS,
          });
          if (!antes) addLog('hub', `«${datos.name}» (${datos.ip}) pide enlace: hay que escribir su código en el panel`);
          try { ws.send(JSON.stringify({ type: 'pairing', ok: true, code, caducaEn: ENLACE_MS })); } catch {}
          pushScreens();
        } else if ((m.type === 'heartbeat' || m.type === 'state' || m.type === 'playback' || m.type === 'ack') && pendienteDeWs(ws)) {
          // Una pantalla pendiente también manda su heartbeat cada 30 s, y puede mandar el aviso
          // de una pieza que no pintó o el ack de un comando que llegó tarde. Antes caía en el
          // 4002 de abajo: el socket se cortaba, el TV reconectaba y el pendiente renacía con
          // otro número, así que el código que se estaba leyendo en la pantalla moría antes de
          // llegar a teclearse —y con él, la pantalla se quedaba secuestrada en un bucle de
          // reconexiones de un segundo. Es señal de vida, no un hello: se anota y se deja la
          // puerta como estaba.
          pendienteDeWs(ws).lastSeen = Date.now();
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
        // La pausa también la manda siempre el TV (una APK vieja no la manda y se queda en 0,
        // que es la única lectura honesta: no sabemos si está congelada).
        if (typeof m.paused === 'boolean') {
          db.prepare('UPDATE screens SET paused = ? WHERE device_id = ?').run(m.paused ? 1 : 0, tv.deviceId);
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
          const nota = typeof m.message === 'string' && m.message ? ` (${m.message})`
            : (!m.ok ? ' (fallo)' : '');
          // Un PLAY_LOOP a medias no es un éxito: la pantalla muestra menos piezas de las
          // pedidas, y eso hay que verlo con warning, no con palomita.
          const marca = !m.ok ? '✘' : nota ? '⚠' : '✔';
          addLog('hub', `${marca} «${p.name}»: ${p.action}${nota}`);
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
      if (!tv) {
        // Era una pantalla pendiente: sin socket ya no hay a quién enrolarla.
        for (const [id, p] of pendientes) if (p.ws === ws) { pendientes.delete(id); pushScreens(); break; }
        return;
      }
      tvs.delete(tv.deviceId);
      db.prepare('UPDATE screens SET connected = 0, last_seen = ? WHERE device_id = ?').run(Date.now(), tv.deviceId);
      addLog('hub', `desconectada «${tv.name}»`);
      pushScreens();
    });
    ws.on('error', () => {});
  } else {
    const u = usuarioDePeticion(req);
    if (!u) { try { ws.close(4003, 'sin sesión'); } catch {} return; }
    ws.kcUser = u.user;
    ws.kcToken = sessionTokenOf(req.headers.cookie);
    panels.set(ws, u.user);
    ws.send(JSON.stringify(mensajePara(u, { type: 'screens', screens: screenRows() })));
    // La pestaña de montaje se pinta sola al abrir el panel: si no, quedaría vacía hasta
    // que alguien pulsara algo.
    if (esAdmin(u)) enviarAdbCompleto(ws).catch(() => {});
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
  // Los códigos de enlace caducan solos: el TV se entera por el cierre del socket, saca un
  // número nuevo en cuanto reconecta y el panel deja de mostrar uno que ya no sirve.
  let bajaDePendentes = false;
  for (const [id, p] of pendientes) {
    if (p.ws.readyState !== 1) { pendientes.delete(id); bajaDePendentes = true; continue; }
    try { p.ws.ping(); } catch {}
    if (now > p.caduca) {
      pendientes.delete(id);
      bajaDePendentes = true;
      addLog('hub', `caducado el código de enlace de «${p.name}»; el TV sacará uno nuevo`);
      try { p.ws.close(4007, 'código caducado'); } catch {}
    }
  }
  if (bajaDePendentes) pushScreens();
}, HEARTBEAT_MS);
heartbeatTimer.unref();

// ---------------------------------------------------------------- descubrimiento UDP
let ultimoAvisoSinIp = 0;
const udp = dgram.createSocket('udp4');
udp.on('message', (msg, rinfo) => {
  if (msg.toString('utf8').trim() !== 'KC_DISCOVER') return;
  const host = ipLan(rinfo.address);
  // Sin IP utilizable se calla: responder con 127.0.0.1 escribe una dirección muerta en el
  // `hub_host` de la pantalla y ahí se queda aunque el hub revuelva con red — el kiosco se
  // pondría a buscar el hub en sí mismo.
  if (!host) {
    if (Date.now() - ultimoAvisoSinIp > 60000) {
      ultimoAvisoSinIp = Date.now();
      addLog('hub', 'descubrimiento UDP sin IP de LAN: no se responde');
    }
    return;
  }
  const reply = JSON.stringify({ type: 'kioskcast-hub', name: os.hostname(), host, httpPort: PORT, wsPath: WS_PATH, secret: HUB_SECRET });
  udp.send(reply, rinfo.port, rinfo.address);
});
udp.on('error', (e) => addLog('hub', `UDP ${UDP_PORT}: ${e.code || e.message}`));
udp.bind(UDP_PORT, () => {
  const a = udp.address();
  addLog('hub', `descubrimiento UDP en ${a.port}`);
});

// ---------------------------------------------------------------- arranque y cierre
/**
 * Deja media y disco coincidiendo antes de aceptar nada:
 *  - filas cuyo fichero ya no está (alguien borró el archivo a mano, o se cayó el rename):
 *    fuera, si no el panel ofrece emitir un vídeo que ninguna pantalla podrá descargar.
 *  - restos de subidas interrumpidas (`upload-*`): fuera, en las dos carpetas.
 *  - ficheros sin fila: se avisan, no se borran. Pueden ser vídeos que alguien metió ahí
 *    a mano, y eso es contenido de David, no basura nuestra.
 */
function reconcileMedia() {
  const huecas = db.prepare('SELECT name FROM media').all()
    .map((r) => r.name).filter((n) => !fs.existsSync(path.join(MEDIA_DIR, n)));
  for (const n of huecas) db.prepare('DELETE FROM media WHERE name = ?').run(n);

  let restos = 0;
  for (const dir of [MEDIA_DIR, TMP_DIR]) {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (f.isFile && f.name.startsWith('upload-')) { fs.rmSync(path.join(dir, f.name), { force: true }); restos++; }
    }
  }

  const sinFila = fs.readdirSync(MEDIA_DIR, { withFileTypes: true })
    .filter((f) => f.isFile && !getMedia.get(f.name) && !f.name.startsWith('upload-'))
    .map((f) => f.name);

  if (huecas.length || restos || sinFila.length) {
    addLog('hub', `comprobación de medios: ${huecas.length} fila(s) sin fichero fuera, `
      + `${restos} resto(s) de subida borrado(s)`
      + (sinFila.length ? `, ${sinFila.length} archivo(s) sin registrar: ${sinFila.join(', ')}` : ', nada sin registrar'));
  }
}

reconcileMedia();

/**
 * Los vídeos subidos antes de existir el analizador no tienen ficha: se calcula al arrancar,
 * sin bloquear el arranque, para que el panel los avise sin necesidad de volver a subirlos.
 */
async function revisarMediosSinAnalizar() {
  const pendientes = db.prepare("SELECT name FROM media WHERE veredicto = ''").all()
    .map((r) => r.name).filter((n) => mediaTypeOf(n) === 'video');
  for (const name of pendientes) {
    try { await analizarYGuardar(name); } catch (e) { addLog('hub', `no se pudo analizar «${name}»: ${e.message}`); }
  }
  if (pendientes.length) broadcastToPanels({ type: 'media' });
}

server.listen(PORT, () => {
  const ip = ipLan() || 'sin IP de LAN';
  console.log('──────────────────────────────────────────────────');
  console.log('  KioskCast Hub');
  console.log(`  Portal:  http://${ip}:${PORT}`);
  console.log(`  WebSocket: ws://${ip}:${PORT}${WS_PATH}`);
  console.log(`  Descubrimiento UDP: puerto ${UDP_PORT}`);
  console.log(`  Medios:  ${MEDIA_DIR}`);
  // Huella, no el secreto: este arranque se copia al log del servicio y desde ahí cualquiera
  // que lea la carpeta tendría la credencial de todas las APK. La huella basta para confirmar
  // que dos equipos comparten el mismo secreto; el valor entero está en data/hub-secret.json.
  console.log(`  Secreto (handshake TV): ${HUB_SECRET.slice(0, 8)}…  [${SECRET_FILE}]`);
  const nCuentas = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const nAdmin = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND activo = 1").get().n;
  console.log(nCuentas
    ? `  Cuentas del portal: ${nCuentas} (${nAdmin} con mando)`
    : '  Contraseña del portal: FALTA — ejecuta «node server.js --set-password»');
  console.log('──────────────────────────────────────────────────');
  addLog('hub', `hub arrancado en ${ip}:${PORT} (udp ${UDP_PORT})`);
  if (ip === 'sin IP de LAN') addLog('hub', 'sin IP de LAN: el descubrimiento UDP no responde hasta que el equipo tenga red');
  revisarMediosSinAnalizar().catch((e) => addLog('hub', `repaso de medios: ${e.message}`));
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
