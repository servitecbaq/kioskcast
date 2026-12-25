/**
 * Copyright (C) 2026 Servitecbaq (David Fragozo). Software libre bajo la GNU General Public
 * License v3 o, a su elección, versión posterior — ver LICENSE y NOTICE. SIN NINGUNA GARANTÍA.
 *
 * Control ADB de las pantallas, para quien monta con el modo desarrollador activado.
 *
 * ADB no se empaqueta con el hub: se busca en `bin/` y en el PATH del sistema y, si no está,
 * se descarga el `platform-tools` de Google (igual que ffmpeg). El hub NO abre un shell: cada
 * orden es una lista fija de argumentos pasada a `spawn`, así que una IP o un número de
 * puerto escritos en el panel no pueden convertirse en un comando.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

const PKG = 'com.servitecbaq.kioskcast';
const ACTIVIDAD = `${PKG}/.MainActivity`;
const VERSION_PLATAFORMA = { win32: 'windows', linux: 'linux', darwin: 'darwin' };
const URL_BASE = 'https://dl.google.com/android/repository/platform-tools-latest';
const MIN_TOOLS_BYTES = 4 * 1024 * 1024;
const TAMANO_ADB_MAX = 20 * 1024 * 1024;

/** `192.168.1.55`, `192.168.1.55:5555` o un nombre de red — sin espacios ni comillas. */
const SERIAL_OK = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,62}$/;
const HOST_OK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const CODIGO_OK = /^[0-9]{4,12}$/;

export function serieValida(serie) {
  const s = String(serie || '').trim();
  return SERIAL_OK.test(s) && !s.startsWith('-') ? s : null;
}

function numeroDePuerto(valor, porDefecto) {
  const n = Number(valor);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : porDefecto;
}

// ---------------------------------------------------------------- localizar adb

function nombreBinario() {
  return process.platform === 'win32' ? 'adb.exe' : 'adb';
}

function lanzar(ruta, args, { timeoutMs = 15_000, binario = false, env, tope } = {}) {
  return new Promise((resolve) => {
    const p = spawn(ruta, args, { windowsHide: true, env });
    const limite = tope || TAMANO_ADB_MAX;
    const acumular = (topeAcumulado) => {
      const trozos = [];
      let largo = 0;
      let corto = false;
      return {
        en(c) {
          if (largo > topeAcumulado) { corto = true; return; }
          largo += c.length;
          trozos.push(Buffer.from(c));
        },
        texto() { return Buffer.concat(trozos).toString('utf8'); },
        binario() { return Buffer.concat(trozos); },
        trunco() { return corto; },
      };
    };
    // En modo binario (screencap) sólo se guarda stdout: lo que salga por stderr es texto de aviso.
    const salida = acumular(limite);
    const errores = binario ? acumular(64 * 1024) : salida;
    p.stdout.on('data', (c) => salida.en(c));
    p.stderr.on('data', (c) => errores.en(c));
    let vencio = false;
    const temporizador = setTimeout(() => { vencio = true; p.kill(); }, timeoutMs);
    p.on('error', (e) => {
      clearTimeout(temporizador);
      resolve({ code: -1, stdout: '', stderr: `no se pudo lanzar adb: ${e.message}` });
    });
    p.on('close', (code) => {
      clearTimeout(temporizador);
      resolve({
        code: code === null ? -1 : code,
        stdout: binario ? salida.binario() : salida.texto(),
        stderr: vencio ? `adb no respondió en ${Math.round(timeoutMs / 1000)} s` : (binario ? errores.texto() : ''),
        trunco: salida.trunco(),
      });
    });
  });
}

async function versionDe(ruta) {
  const r = await lanzar(ruta, ['version'], { timeoutMs: 8_000 });
  const linea = String(r.stdout || '').split(/\r?\n/)[0] || '';
  return r.code === 0 && /Android Debug Bridge/i.test(linea) ? linea.trim() : null;
}

async function dondeEstaEnElPath() {
  const exe = nombreBinario();
  if (process.platform === 'win32') {
    const r = await lanzar('where', [exe], { timeoutMs: 8_000 });
    return String(r.stdout || '').split(/\r?\n/).map((l) => l.trim()).find((l) => l && fs.existsSync(l)) || null;
  }
  for (const carpeta of String(process.env.PATH || '').split(path.delimiter)) {
    if (carpeta && fs.existsSync(path.join(carpeta, exe))) return path.join(carpeta, exe);
  }
  return null;
}

/** Resuelto una sola vez por arranque del hub: bajar 12 MB en cada orden sería absurdo. */
let resuelto = null;

/**
 * Devuelve `{ ruta, origen, version }`. `origen`: 'path' (el del sistema), 'bin' (ya bajado) o
 * 'descargado'. Si no está y no se puede bajar, Error con aviso en español.
 */
export async function obtenerAdb(binDir, alProgreso = () => {}) {
  if (resuelto) return resuelto;
  const señalado = process.env.KIOSKCAST_ADB;
  if (señalado && fs.existsSync(señalado)) {
    const v = await versionDe(señalado);
    if (v) { resuelto = { ruta: señalado, origen: 'path', version: v }; return resuelto; }
  }
  const enBin = path.join(binDir, nombreBinario());
  if (fs.existsSync(enBin)) {
    const v = await versionDe(enBin);
    if (v) { resuelto = { ruta: enBin, origen: 'bin', version: v }; return resuelto; }
  }
  const delPath = await dondeEstaEnElPath();
  if (delPath) {
    const v = await versionDe(delPath);
    if (v) { resuelto = { ruta: delPath, origen: 'path', version: v }; return resuelto; }
  }

  const plataforma = VERSION_PLATAFORMA[process.platform];
  if (!plataforma) {
    throw new Error(`no hay platform-tools descargables para ${process.platform}: instala adb con tu gestor de paquetes`);
  }
  await fsp.mkdir(binDir, { recursive: true });
  const zip = path.join(binDir, `platform-tools-${plataforma}.zip`);
  try {
    await bajar(`${URL_BASE}-${plataforma}.zip`, zip, alProgreso);
    await extraer(zip, binDir);
  } finally {
    await fsp.rm(zip, { force: true }).catch(() => {});
  }
  if (process.platform !== 'win32') await fsp.chmod(enBin, 0o755).catch(() => {});
  const version = await versionDe(enBin);
  if (!version) {
    await fsp.rm(enBin, { force: true });
    throw new Error('la descarga de adb no arranca; inténtalo otra vez o instala los platform-tools en el PC del hub');
  }
  resuelto = { ruta: enBin, origen: 'descargado', version };
  return resuelto;
}

/** Da la ruta resuelta sin tocar la red: el panel la pregunta para saber si ya está listo. */
export function estadoDelBinario() {
  return resuelto;
}

async function bajar(url, destino, alProgreso) {
  const parcial = `${destino}.part`;
  let res;
  try {
    res = await fetch(url, { redirect: 'follow' });
  } catch (e) {
    throw new Error(`no se pudo contactar con dl.google.com: ${e.message}`);
  }
  if (!res.ok || !res.body) throw new Error(`la descarga respondió ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const fd = await fsp.open(parcial, 'w');
  let leido = 0;
  try {
    for await (const trozo of res.body) {
      await fd.write(trozo);
      leido += trozo.length;
      alProgreso(total ? leido / total : 0, leido, total);
    }
  } finally {
    await fd.close().catch(() => {});
  }
  if (leido < MIN_TOOLS_BYTES) {
    await fsp.rm(parcial, { force: true });
    throw new Error(`la descarga quedó en ${(leido / 1048576).toFixed(1)} MB, es un fichero incompleto`);
  }
  await fsp.rename(parcial, destino);
}

/**
 * Descomprime sólo lo que hace falta para hablar con un TV: `adb` y, en Windows, las dos DLL
 * que necesita. El resto del paquete (fastboot, systrace) pesa y aquí sobra.
 *
 * En Windows se llama a `System32\tar.exe` (bsdtar, que sí lee zip) con su ruta absoluta: si se
 * escribe `tar` a secas, en un PC con Git instalado aparece antes el GNU tar de la shell, y ése
 * no abre archivos zip. Como segundo intento va PowerShell con `Expand-Archive`.
 */
async function extraer(zip, binDir) {
  const temporal = path.join(binDir, `pt-${Date.now()}`);
  await fsp.mkdir(temporal, { recursive: true });
  try {
    const intentos = process.platform === 'win32'
      ? [
          () => fs.existsSync('C:\\\\Windows\\\\System32\\\\tar.exe')
            ? lanzar('C:\\\\Windows\\\\System32\\\\tar.exe', ['-xf', zip, '-C', temporal], { timeoutMs: 120_000 })
            : { code: -1, stderr: 'no hay tar de sistema' },
          () => lanzar('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
            // Las rutas viajan por variables de entorno: interpolarlas en el comando permitiría
            // que una carpeta de instalación con comillas se convirtiera en código.
            'Expand-Archive -LiteralPath $env:KCZIP -DestinationPath $env:KCDIR'],
            { timeoutMs: 180_000, env: { ...process.env, KCZIP: zip, KCDIR: temporal } }),
        ]
      : [
          () => lanzar('unzip', ['-q', '-o', zip, '-d', temporal], { timeoutMs: 120_000 }),
          () => lanzar('tar', ['-xf', zip, '-C', temporal], { timeoutMs: 120_000 }),
        ];
    let ultimo = null;
    for (const fn of intentos) {
      ultimo = await fn();
      if (ultimo.code === 0) break;
    }
    if (!ultimo || ultimo.code !== 0) {
      throw new Error(`no se pudo descomprimir platform-tools: ${String(ultimo?.stderr || 'sin descompresor').trim().slice(0, 200)}`);
    }
    const raiz = path.join(temporal, 'platform-tools');
    const necesarios = [nombreBinario(), 'AdbWinApi.dll', 'AdbWinUsbApi.dll'];
    let copiados = 0;
    for (const nombre of necesarios) {
      const origen = path.join(raiz, nombre);
      if (!fs.existsSync(origen)) continue;
      await fsp.copyFile(origen, path.join(binDir, nombre));
      copiados++;
    }
    if (!copiados) throw new Error('el paquete descargado no trae adb; inténtalo otra vez');
  } finally {
    await fsp.rm(temporal, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------- órdenes

/** Ejecuta adb con una lista de argumentos fijada por el llamante (nunca por texto libre). */
async function adb(binDir, args, opts = {}) {
  const info = await obtenerAdb(binDir, opts.alProgreso || (() => {}));
  return { info, ...await lanzar(info.ruta, args, { timeoutMs: opts.timeoutMs ?? 60_000, binario: opts.binario, tope: opts.tope }) };
}

function fallo(r) {
  const texto = `${r.stdout || ''} ${r.stderr || ''}`.replace(/\s+/g, ' ').trim();
  return texto || `adb salió con código ${r.code}`;
}

/** `adb devices -l` -> [{ serie, estado, modelo, producto }] */
export async function dispositivos(binDir) {
  const r = await adb(binDir, ['devices', '-l'], { timeoutMs: 20_000 });
  const out = [];
  for (const linea of String(r.stdout || '').split(/\r?\n/).slice(1)) {
    const partes = linea.trim().split(/\s+/);
    if (partes.length < 2 || !partes[1]) continue;
    const atributos = {};
    for (const campo of partes.slice(2)) {
      const [k, v] = campo.split(':');
      if (k && v) atributos[k] = v;
    }
    out.push({
      serie: partes[0],
      estado: partes[1],
      modelo: atributos.model ? decodeURIComponent(atributos.model.replace(/_/g, ' ')).trim() : '',
      producto: atributos.product || '',
    });
  }
  return out;
}

/** Dispositivos que aceptan conexiones TCP (el estado que da `adb devices` tras un connect). */
export async function conectar(binDir, serie) {
  const s = serieValida(serie);
  if (!s) return { ok: false, error: 'dirección no válida' };
  const r = await adb(binDir, ['connect', s], { timeoutMs: 25_000 });
  const texto = `${r.stdout} ${r.stderr}`.replace(/\s+/g, ' ').trim();
  const ok = /connected to|already connected/i.test(texto) && r.code === 0;
  return { ok, error: ok ? null : (texto || 'el TV no respondió al connect'), texto };
}

export async function desconectar(binDir, serie) {
  const s = serieValida(serie);
  if (!s) return { ok: false, error: 'dirección no válida' };
  const r = await adb(binDir, ['disconnect', s], { timeoutMs: 20_000 });
  return { ok: r.code === 0, texto: `${r.stdout} ${r.stderr}`.replace(/\s+/g, ' ').trim() };
}

/**
 * Enlace por código (Android 11+): el puerto de emparejamiento NO es el 5555, es el que muestra
 * «Depuración inalámbrica» en el TV, y caduca a los pocos minutos.
 */
export async function emparejar(binDir, host, puerto, codigo) {
  const h = String(host || '').trim();
  const c = String(codigo || '').trim();
  if (!HOST_OK.test(h) || h.startsWith('-')) return { ok: false, error: 'dirección no válida' };
  if (!CODIGO_OK.test(c)) return { ok: false, error: 'el código de emparejamiento son dígitos' };
  const r = await adb(binDir, ['pair', `${h}:${numeroDePuerto(puerto, 0)}`, c], { timeoutMs: 30_000 });
  const texto = `${r.stdout} ${r.stderr}`.replace(/\s+/g, ' ').trim();
  const ok = /successfully paired/i.test(texto);
  return { ok, error: ok ? null : (texto || 'el TV rechazó el código'), texto };
}

/** Estado del aparato: modelo, versión de Android y si KioskCast está instalado. */
export async function informe(binDir, serie) {
  const s = serieValida(serie);
  if (!s) return { ok: false, error: 'dirección no válida' };
  const [modelo, version, instalada, enCurso] = await Promise.all([
    shell(binDir, s, ['getprop', 'ro.product.model']),
    shell(binDir, s, ['getprop', 'ro.build.version.release']),
    shell(binDir, s, ['pm', 'path', PKG]),
    shell(binDir, s, ['dumpsys', 'window']),
  ]);
  const apk = instalada.stdout.includes('/base.apk') || instalada.stdout.includes(PKG);
  // `mCurrentFocus=Window{6563cd0 u0 com.vendor.app/.Home}`: lo que interesa es el paquete, que
  // va tras el identificador de la ventana y el de usuario.
  const ventana = String(enCurso.stdout || '').match(/mCurrentFocus=Window\{\S+\s+\S+\s+([^\s/}]+)/)
    || String(enCurso.stdout || '').match(/mFocusedApp=ActivityRecord\{\S+\s+\S+\s+([^\s/}]+)/);
  return {
    ok: true,
    modelo: texto(modelo),
    android: texto(version),
    kioskcast: apk,
    appEnCurso: ventana ? ventana[1] : '',
  };
}

/**
 * Salida limpia de un `getprop`: algunos TV contestan con el aviso de adb metido en stdout, y
 * enseñar «adb.exe: unknown command» como si fuera el modelo del aparato no sirve de nada.
 */
function texto(salida) {
  const t = String(salida?.stdout || '').trim();
  return t && !/adb\.exe:|error:|unknown command/i.test(t) ? t : '';
}

async function shell(binDir, serie, orden) {
  const r = await adb(binDir, ['-s', serie, 'shell', ...orden], { timeoutMs: 45_000 });
  return { code: r.code, stdout: String(r.stdout || ''), stderr: String(r.stderr || '') };
}

/**
 * Monta la pantalla: instalar (o actualizar) la APK que hay en el hub, dar los dos permisos que
 * el instalador de Android no pide y arrancar la app. `alPaso(frase)` alimenta la barra del panel.
 *
 * Sin `SYSTEM_ALERT_WINDOW` la emisión se oye pero no se ve cuando el TV tiene otra app delante;
 * sin `GET_USAGE_STATS` el panel no sabe qué app está al frente. Ambos se pierden al desinstalar.
 */
export async function montar(binDir, serie, apk, alPaso = () => {}) {
  const s = serieValida(serie);
  if (!s) return { ok: false, error: 'dirección no válida' };
  if (!apk || !fs.existsSync(apk)) return { ok: false, error: 'la APK no está en el hub' };
  alPaso('instalando la APK');
  const inst = await adb(binDir, ['-s', s, 'install', '-r', '-t', apk], { timeoutMs: 15 * 60_000 });
  const textoInst = `${inst.stdout} ${inst.stderr}`.replace(/\s+/g, ' ').trim();
  if (!/Success/i.test(textoInst)) {
    // SIGNATURE_REQUIRED es el caso real: el TV tiene una KioskCast firmada con otra clave.
    return { ok: false, error: `no se instaló: ${textoInst || `código ${inst.code}`}`, clave: /SIGNATURE|INSTALL_FAILED_UPDATE_INCOMPATIBLE/i.test(textoInst) };
  }
  const pasos = [
    ['permiso de superposición', ['shell', 'appops', 'set', PKG, 'SYSTEM_ALERT_WINDOW', 'allow']],
    ['permiso de apps en primer plano', ['shell', 'appops', 'set', PKG, 'GET_USAGE_STATS', 'allow']],
    ['arrancando KioskCast', ['shell', 'am', 'start', '-n', ACTIVIDAD]],
  ];
  const avisos = [];
  for (const [frase, args] of pasos) {
    alPaso(frase);
    const r = await adb(binDir, ['-s', s, ...args], { timeoutMs: 45_000 });
    if (r.code !== 0) avisos.push(`${frase}: ${fallo(r)}`.slice(0, 160));
  }
  return { ok: true, aviso: avisos.length ? avisos.join(' / ') : null };
}

/** Vuelve a dar los dos permisos sin reinstalar: se pierden al desinstalar, no al actualizar. */
export async function concederPermisos(binDir, serie) {
  const s = serieValida(serie);
  if (!s) return { ok: false, error: 'dirección no válida' };
  const avisos = [];
  for (const op of ['SYSTEM_ALERT_WINDOW', 'GET_USAGE_STATS']) {
    const r = await adb(binDir, ['-s', s, 'shell', 'appops', 'set', PKG, op, 'allow'], { timeoutMs: 30_000 });
    if (r.code !== 0) avisos.push(`${op}: ${fallo(r)}`.slice(0, 140));
  }
  return { ok: avisos.length === 0, aviso: avisos.join(' / ') || null };
}

/** Fuerza el cierre de la app: la salida de emergencia cuando el kiosco no se suelta. */
export async function soltar(binDir, serie) {
  const s = serieValida(serie);
  if (!s) return { ok: false, error: 'dirección no válida' };
  const r = await adb(binDir, ['-s', s, 'shell', 'am', 'force-stop', PKG], { timeoutMs: 30_000 });
  return { ok: r.code === 0, error: r.code === 0 ? null : fallo(r) };
}

export async function arrancar(binDir, serie) {
  const s = serieValida(serie);
  if (!s) return { ok: false, error: 'dirección no válida' };
  const r = await adb(binDir, ['-s', s, 'shell', 'am', 'start', '-n', ACTIVIDAD], { timeoutMs: 30_000 });
  return { ok: /Starting: Intent|Success/i.test(`${r.stdout}${r.stderr}`), error: null, texto: `${r.stdout} ${r.stderr}`.replace(/\s+/g, ' ').trim() };
}

/**
 * Foto de lo que hay en la pantalla, sin pasar por la app: sirve cuando el agente está colgado,
 * justo el caso en que el botón «captura» de la tarjeta no contesta.
 *
 * Ciertos TV (el TCL, por ejemplo) escriben en la salida del `exec-out` su propia basura de
 * arranque de shell — «Init wrapper system communicator...» — antes de los bytes de la imagen,
 * así que la foto se recorta desde la firma PNG. Lo que sobre después del IEND se ignora igual.
 */
export async function captura(binDir, serie) {
  const s = serieValida(serie);
  if (!s) return { ok: false, error: 'dirección no válida' };
  const r = await adb(binDir, ['-s', s, 'exec-out', 'screencap', '-p'], { timeoutMs: 45_000, binario: true });
  const png = recortarImagen(r.stdout);
  if (r.code !== 0 || !png) {
    const bruto = Buffer.isBuffer(r.stdout) ? r.stdout.length : 0;
    return { ok: false, error: bruto
      ? `el TV contestó con ${bruto} bytes que no son una imagen (¿captura bloqueada por seguridad?)`
      : 'el TV no devolvió ninguna imagen (¿captura bloqueada por seguridad?)' };
  }
  return { ok: true, png };
}

// ---------------------------------------------------------------- consola

/** Lo que escribe el administrador va a la shell del TV: no es un terminal de este PC. */
const CONSOLA_LARGO_MAX = 2000;
const CONSOLA_TOPE_TEXTO = 200 * 1024;
// Una foto de un TV 4K pasa con holgura del medio megabyte: el tope del texto la partiría por la
// mitad y el navegador mostraría un hueso roto, así que `exec-out` tiene su propio techo.
const CONSOLA_TOPE_BYTES = 6 * 1024 * 1024;
const CONSOLA_TIEMPO_MAX = 120_000;

/** PNG o JPEG recortado de la basura que ciertos TV escriben delante; null si no hay imagen. */
function recortarImagen(bruto, { fotoIncompleta = false } = {}) {
  const buf = Buffer.isBuffer(bruto) ? bruto : Buffer.alloc(0);
  const firma = buf.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (firma >= 0) {
    const png = buf.subarray(firma);
    const fin = png.lastIndexOf(Buffer.from('IEND', 'ascii'));
    if (fin > 0) return png.subarray(0, fin + 8);
    // Un PNG sin cierre es una foto a medias: el panel la pintaría rota, así que se avisa.
    return fotoIncompleta ? null : png;
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    const fin = buf.lastIndexOf(Buffer.from([0xff, 0xd9]));
    if (fin > 1) return buf.subarray(0, fin + 2);
    return fotoIncompleta ? null : buf;
  }
  return null;
}

/**
 * Una orden suelta, tal cual la escribe él, y su salida.
 *
 * La línea viaja como UN solo argumento de `adb`, así que lo que la interpreta es el shell del
 * televisor: nada de aquí se ejecuta en el PC del hub, y ni una IP ni una comilla pueden
 * convertirse en una opción de adb (ésa va antes de `shell` y aquí la pone el hub).
 *
 * No es un terminal interactivo: `adb shell` sin TTY no levanta un bucle de lectura, y empaquetar
 * uno (node-pty) exigiría un binario nativo para el ABI del Node del instalador. Lo que se pierde
 * es lo que necesita teclado —`top`, `logcat -c` a chorro—, y para eso está el timeout.
 */
export async function consola(binDir, serie, linea, { modo = 'shell', timeoutMs = 20_000 } = {}) {
  const s = serieValida(serie);
  if (!s) return { ok: false, error: 'dirección no válida' };
  const texto = String(linea ?? '').replace(/\r/g, '').trim();
  if (!texto) return { ok: false, error: 'escribe una orden' };
  if (texto.length > CONSOLA_LARGO_MAX) return { ok: false, error: `la orden no pasa de ${CONSOLA_LARGO_MAX} caracteres` };
  const verbo = modo === 'exec-out' ? 'exec-out' : 'shell';
  const tiempo = Math.min(Math.max(Number(timeoutMs) || 20_000, 2_000), CONSOLA_TIEMPO_MAX);
  const binario = verbo === 'exec-out';
  const inicio = Date.now();
  const r = await adb(binDir, ['-s', s, verbo, texto], {
    timeoutMs: tiempo, binario, tope: binario ? CONSOLA_TOPE_BYTES : CONSOLA_TOPE_TEXTO,
  });

  if (binario) {
    const imagen = recortarImagen(r.stdout, { fotoIncompleta: !!r.trunco });
    if (imagen) {
      const mime = imagen[0] === 0x89 ? 'image/png' : 'image/jpeg';
      return { ok: true, codigo: r.code, imagen: `data:${mime};base64,${imagen.toString('base64')}`, bytes: imagen.length };
    }
    if (r.trunco) {
      return { ok: false, error: `la imagen pasa de ${Math.round(CONSOLA_TOPE_BYTES / 1024)} KB y se quedó a medias`, ms: Date.now() - inicio };
    }
  }
  const bruto = binario ? Buffer.from(r.stdout || []).toString('utf8') : String(r.stdout || '');
  if (r.code === -1 && !bruto) return { ok: false, error: r.stderr || 'no se pudo lanzar adb', ms: Date.now() - inicio };
  // Si lo que salió no era texto, no se le manda al panel un muro de glifos: se avisa del tamaño.
  const nulos = (bruto.match(/\x00/g) || []).length;
  const salida = nulos > bruto.length / 20
    ? `(${bruto.length} bytes binarios, ${nulos} nulos: se omite el contenido)`
    : bruto;
  return {
    ok: r.code !== -1,
    codigo: r.code,
    salida: `${salida}${r.stderr ? `\n${r.stderr}` : ''}`,
    trunco: !!r.trunco,
    ms: Date.now() - inicio,
  };
}

// ---------------------------------------------------------------- escaneo de la red

/** Puerto abierto en `host:puerto` (con tiempo de espera corto: se prueban 254 direcciones). */
export function puertoAbierto(host, puerto, timeoutMs = 400) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port: puerto });
    const terminar = (abierto) => {
      clearTimeout(temporizador);
      sock.destroy();
      resolve(abierto);
    };
    const temporizador = setTimeout(() => terminar(false), timeoutMs);
    sock.once('connect', () => terminar(true));
    sock.once('error', () => terminar(false));
    sock.once('timeout', () => terminar(false));
  });
}

/** Direcciones IPv4 de esta máquina en interfaces activas, para deducir la /24 del hub. */
export function subredesLocales() {
  const prefijos = new Set();
  for (const [nombre, direcciones] of Object.entries(os.networkInterfaces())) {
    for (const d of direcciones || []) {
      if (d.family !== 'IPv4' || d.internal) continue;
      // Se descartan los enlaces APIPA (169.254.x): sin DHCP no hay TV detrás.
      if (d.address.startsWith('169.254.')) continue;
      prefijos.add(d.address.split('.').slice(0, 3).join('.'));
    }
  }
  return [...prefijos];
}

/**
 * Busca TVs con depuración por red en la /24 del hub (puerto 5555) y devuelve las que abren.
 * `hosts` permite una lista explícita; si no, se barre la subred. Va de 32 en 32 para no
 * congelar el hub con 254 sockets a la vez.
 */
export async function buscarPantallas(alHallar = () => {}, prefijos = subredesLocales()) {
  const candidatos = [];
  for (const prefijo of prefijos) {
    for (let i = 1; i <= 254; i++) candidatos.push(`${prefijo}.${i}`);
  }
  const encontrados = [];
  for (let i = 0; i < candidatos.length; i += 32) {
    const bloque = candidatos.slice(i, i + 32);
    const resultados = await Promise.all(bloque.map(async (h) => (await puertoAbierto(h, 5555)) ? h : null));
    for (const h of resultados) {
      if (h) { encontrados.push(h); alHallar(h, encontrados.length); }
    }
  }
  return [...new Set(encontrados)];
}

export const PAQUETE_TV = PKG;
