/**
 * Copyright (C) 2026 Servitecbaq (David Fragozo). Software libre bajo la GNU General Public
 * License v3 o, a su elección, versión posterior — ver LICENSE y NOTICE. SIN NINGUNA GARANTÍA.
 *
 * Analizador de vídeos sin dependencias: lee lo justo del contenedor MP4/MOV para saber
 * resolución, cuadros por segundo y perfil/nivel de códec, y decide si un televisor Android
 * medio puede decodificarlo.
 *
 * Por qué hace falta: el TV no avisa de antemano. Si el archivo va por encima de lo que su
 * decodificador admite, Media3 falla al preparar la pista y en pantalla no cambia nada — que
 * es exactamente el aspecto de un fallo de caché. Medido en el TCL (C06, Android 11):
 * `avc1.4D4034` (High@L5.2) a 3840x2160@60 lo rechazan `OMX.MS.AVC.Decoder` (por perfil/nivel)
 * y `c2.android.avc.decoder` (por tamaño/tasa).
 *
 * Sólo se leen las cabeceras: el `moov` suele estar al principio o al final del archivo y
 * rara vez pasa de unos pocos megas, así que un vídeo de 55 MB no entra en memoria.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_CABEZAS = 128;

function u16(b, o) { return b.readUInt16BE(o); }
function u32(b, o) { return b.readUInt32BE(o); }

/** Hijos de `buf` entre `start` y `end` (caja estándar de 32 bits, con desvío a 64). */
function* cajas(buf, start, end) {
  let o = start;
  while (o + 8 <= end) {
    let size = u32(buf, o);
    const type = buf.toString('latin1', o + 4, o + 8);
    let cuerpo = o + 8;
    if (size === 1) {
      if (o + 16 > end) return;
      const grande = buf.readBigUInt64BE(o + 8);
      size = Number(grande);
      cuerpo = o + 16;
    } else if (size === 0) {
      size = end - o;
    }
    if (size < 8 || o + size > end) return;
    yield { type, desde: cuerpo, hasta: o + size };
    o += size;
  }
}

/** Primera caja hija de un tipo dado, buscando en profundidad. */
function buscar(buf, start, end, tipo, prof = 0) {
  if (prof > 10) return null;
  for (const c of cajas(buf, start, end)) {
    if (c.type === tipo) return c;
    if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'udta', 'edts'].includes(c.type)) {
      const h = buscar(buf, c.desde, c.hasta, tipo, prof + 1);
      if (h) return h;
    }
  }
  return null;
}

function* todas(buf, start, end, tipo, prof = 0) {
  for (const c of cajas(buf, start, end)) {
    if (c.type === tipo) yield c;
    else if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'udta', 'edts'].includes(c.type)) yield* todas(buf, c.desde, c.hasta, tipo, prof + 1);
  }
  void prof;
}

/** Posición del `moov` sin cargar el archivo: se escanean las cabeceras de nivel 0. */
async function localizarMoov(fd, tamano) {
  const cab = Buffer.alloc(32);
  let o = 0;
  for (let i = 0; i < MAX_CABEZAS && o + 8 <= tamano; i++) {
    const { bytesRead } = await fd.read(cab, 0, 16, o);
    if (bytesRead < 16) break;
    const tipo = cab.toString('latin1', 4, 8);
    let size = cab.readUInt32BE(0);
    let cuerpo = 8;
    if (size === 1) {
      size = Number(cab.readBigUInt64BE(8));
      cuerpo = 16;
    } else if (size === 0) {
      size = tamano - o;
    }
    if (size < 8) break;
    if (tipo === 'moov') return { desde: o + cuerpo, hasta: o + size, tamaño: size };
    o += size;
  }
  return null;
}

const NIVELES_AVC = { 9: '1', 10: '1b', 11: '1.1', 12: '1.2', 13: '1.3', 20: '2', 21: '2.1', 22: '2.2', 30: '3', 31: '3.1', 32: '3.2', 40: '4', 41: '4.1', 42: '4.2', 50: '5', 51: '5.1', 52: '5.2', 60: '6', 61: '6.1', 62: '6.2', 63: '6.3' };
const PERFILES_AVC = { 66: 'Baseline', 77: 'Main', 88: 'Extended', 100: 'High', 110: 'High 10', 122: 'High 4:2:2', 244: 'High 4:4:4' };

/** fps y duración en segundos: la media ponderada de `stts` contra la timescale de la pista. */
function tasaDe(buf, stsd, stts, timescale) {
  void stsd;
  if (!stts || !timescale) return {};
  const n = u32(buf, stts.desde + 4);
  let cuadros = 0;
  let dur = 0;
  for (let i = 0; i < n; i++) {
    const e = stts.desde + 8 + i * 8;
    if (e + 8 > stts.hasta) break;
    const c = u32(buf, e);
    const d = u32(buf, e + 4);
    if (!c || !d) continue;
    cuadros += c;
    dur += c * d;
  }
  if (!cuadros || !dur) return {};
  return { fps: (timescale * cuadros) / dur, duracion: dur / timescale };
}

/**
 * Devuelve `{ ancho, alto, fps, duracion, codec, perfil, nivel, etiqueta, veredicto, motivo }`
 * o null si el
 * archivo no es un MP4/MOV o no se le entiende. `veredicto` es 'ok' | 'marginal' | 'excede'.
 */
export async function analizarArchivo(file) {
  const ext = path.extname(String(file)).toLowerCase();
  if (!['.mp4', '.m4v', '.mov'].includes(ext)) return null;
  let fd;
  try {
    fd = await fs.open(file, 'r');
    const { size } = await fd.stat();
    const moov = await localizarMoov(fd, size);
    if (!moov) return null;
    // Un moov desmesurado no merece cargarse entero: con 32 MB de cabecera ya va suelto.
    const largo = Math.min(moov.hasta - moov.desde, 32 * 1024 * 1024);
    const buf = Buffer.allocUnsafe(largo);
    const { bytesRead } = await fd.read(buf, 0, largo, moov.desde);
    if (bytesRead < largo) return null;

    for (const trak of todas(buf, 0, buf.length, 'trak')) {
      const hdlr = buscar(buf, trak.desde, trak.hasta, 'hdlr');
      if (!hdlr || buf.toString('latin1', hdlr.desde + 8, hdlr.desde + 12) !== 'vide') continue;
      const tkhd = buscar(buf, trak.desde, trak.hasta, 'tkhd');
      const mdhd = buscar(buf, trak.desde, trak.hasta, 'mdhd');
      const stbl = buscar(buf, trak.desde, trak.hasta, 'stbl');
      if (!tkhd) continue;
      const baseTk = tkhd.desde + (buf[tkhd.desde] === 1 ? 88 : 76);
      // tkhd trae el tamaño *de presentación* en fijo 16.16; si la pista está apagada sale 0
      // y hay que mirar stsd, que trae los píxeles reales de la muestra.
      let ancho = (u32(buf, baseTk) >> 16) >>> 0;
      let alto = (u32(buf, baseTk + 4) >> 16) >>> 0;
      const timescale = mdhd ? u32(buf, mdhd.desde + (buf[mdhd.desde] === 1 ? 20 : 12)) : 0;
      const stsd = stbl ? buscar(buf, stbl.desde, stbl.hasta, 'stsd') : null;
      const stts = stbl ? buscar(buf, stbl.desde, stbl.hasta, 'stts') : null;
      const zona = stsd ? buf.subarray(stsd.desde, stsd.hasta) : null;
      let codec = null, perfil = null, nivel = null;
      if (zona) {
        // Primera entrada de muestra: cuerpo en +16 (versión+flags+recuento, luego tamaño+fourcc).
        if (!ancho || !alto) {
          ancho = u16(zona, 16 + 24);
          alto = u16(zona, 16 + 26);
        }
        for (const fourcc of ['avc1', 'avc3', 'hvc1', 'hev1', 'mp4v', 'vp09', 'dvav']) {
          const i = zona.indexOf(fourcc);
          if (i < 0) continue;
          codec = fourcc;
          // `k` cae sobre el fourcc de la caja; su cuerpo empieza cuatro bytes después.
          if (fourcc.startsWith('avc')) {
            const k = zona.indexOf('avcC');
            if (k > 0) { perfil = zona[k + 5]; nivel = zona[k + 7]; }
          } else if (fourcc === 'hvc1' || fourcc === 'hev1') {
            const k = zona.indexOf('hvcC');
            if (k > 0) { perfil = zona[k + 5] & 0x1f; nivel = zona[k + 16]; }
          }
          break;
        }
      }
      const { fps, duracion } = tasaDe(buf, stsd, stts, timescale);
      if (!ancho || !alto) continue;
      return {
        ancho, alto, fps: fps ? Math.round(fps * 100) / 100 : null,
        duracion: duracion ? Math.round(duracion * 100) / 100 : null,
        codec, perfil, nivel,
        ...veredicto({ ancho, alto, fps, codec, perfil, nivel }),
      };
    }
    return null;
  } catch (e) {
    console.error(`analizador ${file}: ${e.message}`);
    return null;
  } finally {
    await fd?.close().catch(() => {});
  }
}

/**
 * Las cajas de 1080p a 60 y de 4K a 30 van justas para un panel de TV corriente: se mide en
 * cuadros por segundo, no en píxeles, que es lo que de verdad aguantan los decodificadores.
 * Por encima de 4K30 ya no es «a ver si cuela»: los TV de gama baja lo rechazan de plano.
 */
function veredicto({ ancho, alto, fps, codec, perfil, nivel }) {
  const t = fps || 30;
  const carga = ancho * alto * t;
  const etiqueta = `${ancho}x${alto}${fps ? `@${t % 1 ? t.toFixed(2).replace(/0+$/, '') : t}` : ''}`;
  const perf = codec && codec.startsWith('avc') && nivel != null
    ? ` ${PERFILES_AVC[perfil] || `perfil ${perfil}`}@L${NIVELES_AVC[nivel] || nivel}` : '';
  const detalle = `${etiqueta}${perf}`;
  if (carga <= 1920 * 1080 * 60) return { etiqueta: detalle, veredicto: 'ok', motivo: '' };
  if (carga <= 3840 * 2160 * 30) {
    return { etiqueta: detalle, veredicto: 'marginal', motivo: `4K a ${Math.round(t)} fps: muchos TV de gama baja no lo llegan` };
  }
  return {
    etiqueta: detalle, veredicto: 'excede',
    motivo: 'por encima de lo que decodifica un TV Android corriente (tope 1080p60 / 4K30)',
  };
}

/** Descripción corta para el bitácora y el panel. */
export function textoAnalisis(a) {
  if (!a) return null;
  return a.motivo ? `${a.etiqueta} → ${a.motivo}` : a.etiqueta;
}
