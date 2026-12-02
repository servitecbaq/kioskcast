/**
 * Copyright (C) 2026 Servitecbaq (David Fragozo). Software libre bajo la GNU General Public
 * License v3 o, a su elección, versión posterior — ver LICENSE y NOTICE. SIN NINGUNA GARANTÍA.
 *
 * Recodificar vídeos con ffmpeg: el analizador dice que un TV no decodifica cierta pieza y
 * aquí está la salida — bajarla a 1080p (o 4K30), que es lo que aguantan los decodificadores
 * de los Android TV de gama media.
 *
 * ffmpeg no se empaqueta con el hub: se descarga la primera vez que hace falta a `bin/`
 * (build estática de ffmpeg-static, sin cuenta y sin instalador). Si ya hay un ffmpeg en el
 * PATH del sistema, ése se usa antes de bajar nada.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TAG = 'b6.1.1';
const ASSET = { win32: 'ffmpeg-win32-x64', linux: 'ffmpeg-linux-x64' };
const URL_BASE = `https://github.com/eugeneware/ffmpeg-static/releases/download/${TAG}`;
const MIN_TAMANO = 20 * 1024 * 1024;

export function nombreBinario() {
  return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
}

/** Versión ejecutable que hay en `ruta`, o null si no arranca. */
async function versionDe(ruta) {
  return new Promise((resolve) => {
    const p = spawn(ruta, ['-hide_banner', '-version'], { windowsHide: true });
    let salida = '';
    p.stdout.on('data', (c) => { salida += c; if (salida.length > 400) p.kill(); });
    p.on('error', () => resolve(null));
    p.on('close', () => resolve(salida.split('\n')[0]?.trim() || null));
  });
}

async function hayEnElPath() {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const ruta = process.platform === 'win32'
    ? await whereExe(exe)
    : (process.env.PATH || '').split(path.delimiter).map((d) => path.join(d, exe)).find((c) => fs.existsSync(c));
  if (!ruta) return null;
  return (await versionDe(ruta)) ? ruta : null;
}

function whereExe(exe) {
  return new Promise((resolve) => {
    const p = spawn('where', [exe], { windowsHide: true });
    let out = '';
    p.stdout.on('data', (c) => { out += c; });
    p.on('error', () => resolve(null));
    p.on('close', () => {
      const primera = out.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      resolve(primera || null);
    });
  });
}

/**
 * Devuelve `{ ruta, origen, version }`. `origen` es 'path' (el del sistema), 'bin' (ya estaba
 * descargado) o 'descargado'. Si ni está ni se puede bajar, lanza un Error con el aviso en
 * español para el panel.
 */
export async function obtenerFfmpeg(binDir, alProgreso = () => {}) {
  const enBin = path.join(binDir, nombreBinario());
  if (fs.existsSync(enBin)) {
    const version = await versionDe(enBin);
    if (version) return { ruta: enBin, origen: 'bin', version };
  }
  const delPath = await hayEnElPath();
  if (delPath) return { ruta: delPath, origen: 'path', version: await versionDe(delPath) };

  const asset = ASSET[process.platform];
  if (!asset) {
    throw new Error(`no hay build descargable para ${process.platform}: instala ffmpeg con tu gestor de paquetes`);
  }
  await fsp.mkdir(binDir, { recursive: true });
  await bajar(`${URL_BASE}/${asset}`, enBin, alProgreso);
  if (process.platform !== 'win32') await fsp.chmod(enBin, 0o755).catch(() => {});
  const version = await versionDe(enBin);
  if (!version) {
    await fsp.rm(enBin, { force: true });
    throw new Error('la descarga de ffmpeg no arranca; inténtalo otra vez o instala ffmpeg en el PC del hub');
  }
  return { ruta: enBin, origen: 'descargado', version };
}

/** Descarga con progreso (0..1) y descarta ficheros falsos: HTML de error, truncados, etc. */
async function bajar(url, destino, alProgreso) {
  const parcial = `${destino}.part`;
  let res;
  try {
    res = await fetch(url, { redirect: 'follow' });
  } catch (e) {
    throw new Error(`no se pudo contactar con github: ${e.message}`);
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
  if (leido < MIN_TAMANO) {
    await fsp.rm(parcial, { force: true });
    throw new Error(`la descarga quedó en ${(leido / 1048576).toFixed(1)} MB, es un fichero incompleto`);
  }
  await fsp.rename(parcial, destino);
}

/** Píxeles por segundo que admite el TV: con este tope se eligen alto y fps de salida. */
export function objetivoDe(ficha) {
  const fpsSrc = Math.round(ficha?.fps || 30);
  const alto = 1080;
  const fps = Math.min(fpsSrc, 60);
  return { alto, fps };
}

/**
 * Recodifica `src` a `dst`. `alProgreso(0..1, segundosHechos)` con la salida de `-progress`.
 * El fichero se escribe con nombre nuevo y `-movflags +faststart` para que el TV pueda
 * empezar a leer sin esperar al final.
 */
export function recodificar({ ffmpeg, src, dst, alto, fps, duracion, alProgreso = () => {} }) {
  const nivel = alto > 1920 ? '5.1' : '4.2';
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostats', '-y', '-progress', 'pipe:1',
    '-i', src,
    '-map', '0:v:0', '-map', '0:a:0?',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
    '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-level', nivel,
    // `-2` deja el ancho par (obligatorio en yuv420p) guardando la proporción; el alto se
    // recorta sólo si el original lo pasa, y la coma va escapada porque el parser de ffmpeg
    // la usa para separar filtros.
    '-vf', `scale=-2:min(ih\\,${alto || 1080})`,
    '-movflags', '+faststart',
    '-c:a', 'copy',
  ];
  if (fps) args.push('-r', String(fps));
  args.push(dst);

  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, args, { windowsHide: true });
    let err = '';
    let cola = '';
    p.stdout.on('data', (c) => {
      cola += c.toString('latin1');
      let i;
      while ((i = cola.indexOf('\n')) >= 0) {
        const linea = cola.slice(0, i).trim();
        cola = cola.slice(i + 1);
        const m = /^out_time_ms=(\d+)$/.exec(linea);
        if (!m || !duracion) continue;
        const seg = Number(m[1]) / 1e6;
        alProgreso(Math.max(0, Math.min(1, seg / duracion)), seg);
      }
    });
    p.stderr.on('data', (c) => {
      err += c.toString('latin1');
      if (err.length > 4000) err = err.slice(-4000);
    });
    p.on('error', (e) => reject(new Error(`no se pudo lanzar ffmpeg: ${e.message}`)));
    p.on('close', async (code) => {
      if (code !== 0) {
        await fsp.rm(dst, { force: true }).catch(() => {});
        return reject(new Error(err.trim() ? `ffmpeg: ${err.trim().split(/\r?\n/).slice(-3).join(' / ')}` : `ffmpeg salió con código ${code}`));
      }
      const st = await fsp.stat(dst).catch(() => null);
      if (!st || st.size < 1024) return reject(new Error('la recodificación salió vacía'));
      resolve(st.size);
    });
  });
}
