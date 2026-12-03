// Convierte un .md de este repo a HTML con estilo de impresión y llama al navegador
// para sacar el PDF. Sin dependencias: cubre lo que usan estas notas (títulos, párrafos,
// listas, tablas, código en bloque e inline, negrita, cursiva y reglas horizontales).
//
//   node docs/hacer-pdf.mjs docs/manual-de-operacion.md
//
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename, resolve, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';

const origen = process.argv[2];
if (!origen) { console.error('falta el .md'); process.exit(1); }

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) => esc(s)
  .replace(/`([^`]+)`/g, (_, c) => `<code>${c.replace(/\\\|/g, '|')}</code>`)
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  .replace(/\\-/g, '-');

const lineas = readFileSync(origen, 'utf8').replace(/\r/g, '').split('\n');
const salida = [];
let i = 0;
while (i < lineas.length) {
  const l = lineas[i];

  if (l.startsWith('```')) {
    const buf = [];
    for (i++; i < lineas.length && !lineas[i].startsWith('```'); i++) buf.push(lineas[i]);
    i++;
    salida.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
    continue;
  }
  const m = /^(#{1,4})\s+(.*)$/.exec(l);
  if (m) { salida.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); i++; continue; }
  if (/^---+\s*$/.test(l)) { salida.push('<hr>'); i++; continue; }
  const img = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(l.trim());
  if (img) {
    const [, alt, src] = img;
    const ruta = /^https?:/.test(src)
      ? src
      : 'file:///' + resolve(dirname(origen), src).replace(/\\/g, '/');
    // Un .svg se trata como ilustración (centrada y más pequeña); lo demás, captura de pantalla.
    const clase = /\.svg(\?|$)/i.test(src) ? ' class="illo"' : '';
    salida.push(`<figure${clase}><img src="${ruta}" alt="${esc(alt)}">` +
      `${alt ? `<figcaption>${esc(alt)}</figcaption>` : ''}</figure>`);
    i++;
    continue;
  }
  if (l.trim() === '[[page]]') { salida.push('<div class="pagebreak"></div>'); i++; continue; }
  if (/^>\s?/.test(l.trim())) {
    const par = [];
    for (; i < lineas.length && /^>\s?/.test(lineas[i].trim()); i++) par.push(lineas[i].trim().replace(/^>\s?/, ''));
    salida.push(`<blockquote>${inline(par.join(' '))}</blockquote>`);
    continue;
  }
  const esItem = /^\s*([-*]\s+|\d+\.\s+)/.test(l);
  if (esItem) {
    const ordenada = /^\s*\d+\.\s+/.test(l);
    const items = [];
    while (i < lineas.length) {
      const s = lineas[i];
      const m = (ordenada ? /^\s*\d+\.\s+(.*)$/ : /^\s*[-*]\s+(.*)$/).exec(s);
      if (m) { items.push(m[1]); i++; continue; }
      const continuación = s.trim() !== '' && /^\s/.test(s) && items.length &&
        !/^\s*([-*]\s+|\d+\.\s+)/.test(s);
      if (continuación) { items[items.length - 1] += ' ' + s.trim(); i++; continue; }
      break;
    }
    const etiqueta = ordenada ? 'ol' : 'ul';
    salida.push(`<${etiqueta}>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</${etiqueta}>`);
    continue;
  }
  if (l.includes('|') && i + 1 < lineas.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lineas[i + 1]) && lineas[i + 1].includes('-')) {
    const celdas = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
    const cab = celdas(l);
    i += 2;
    const filas = [];
    for (; i < lineas.length && lineas[i].includes('|'); i++) filas.push(celdas(lineas[i]));
    salida.push(
      `<table><thead><tr>${cab.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead>` +
      `<tbody>${filas.map((f) => `<tr>${f.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
    continue;
  }
  if (l.trim() === '') { i++; continue; }
  const par = [];
  for (; i < lineas.length && lineas[i].trim() !== '' && !/^(#|```|\s*[-*]\s|---|!\[|>)/.test(lineas[i]); i++)
    par.push(lineas[i]);
  salida.push(`<p>${inline(par.join(' '))}</p>`);
}

const html = `<!doctype html><html lang="es"><meta charset="utf-8"><title>${inline(basename(origen))}</title>
<style>
 @page { size: A4; margin: 18mm 16mm; }
 body { font: 10.5pt/1.5 "Segoe UI", system-ui, sans-serif; color: #14283f; margin: 0; }
 h1 { font-size: 19pt; border-bottom: 2px solid #19afaf; padding-bottom: 4pt; margin: 0 0 12pt; }
 h2 { font-size: 14pt; margin: 20pt 0 6pt; break-after: avoid; }
 h3 { font-size: 11.5pt; margin: 12pt 0 4pt; break-after: avoid; }
 p, li { margin: 0 0 6pt; }
 ul { margin: 0 0 8pt; padding-left: 16pt; }
 code { background: #eef3f8; padding: 1pt 3pt; border-radius: 3pt; font: 9.5pt/1.4 Consolas, monospace; }
 pre { background: #f4f7fa; border: 1px solid #dbe4ee; border-radius: 4pt; padding: 8pt; overflow-x: hidden; break-inside: avoid; }
 pre code { background: none; padding: 0; }
 table { border-collapse: collapse; width: 100%; margin: 0 0 10pt; font-size: 9.5pt; break-inside: avoid; }
 th, td { border: 1px solid #cfd9e6; padding: 4pt 6pt; text-align: left; vertical-align: top; }
 th { background: #e7f4f4; }
 hr { border: 0; border-top: 1px solid #cfd9e6; margin: 14pt 0; }
 figure { margin: 0 0 12pt; break-inside: avoid; }
 figure img { width: 100%; border: 1px solid #dbe4ee; border-radius: 4pt; }
 figure.illo { text-align: center; }
 figure.illo img { width: 60%; border: 0; }
 figcaption { font-size: 9pt; color: #5b7186; margin-top: 4pt; }
 .pagebreak { break-before: page; }
 blockquote { margin: 0 0 10pt; padding: 7pt 11pt; background: #eef7f7;
              border-left: 3pt solid #19afaf; border-radius: 0 4pt 4pt 0; font-size: 10pt; }
</style>
${salida.join('\n')}`;

const temp = mkdtempSync(join(tmpdir(), 'kc-pdf-'));
const interim = join(temp, basename(origen).replace(/\.md$/, '.html'));
writeFileSync(interim, html);

const navegadores = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];
const exe = navegadores.find((n) => { try { readFileSync(n); return true; } catch { return false; } });
if (!exe) { console.error('ni Chrome ni Edge; HTML en ' + interim); process.exit(1); }

const pdf = resolve(dirname(origen), basename(origen).replace(/\.md$/, '.pdf'));
const r = spawnSync(exe, ['--headless=new', '--disable-gpu', '--no-pdf-header-footer',
  '--virtual-time-budget=20000',
  `--print-to-pdf=${pdf}`, 'file:///' + interim.replace(/\\/g, '/')], { stdio: 'inherit' });
console.log(r.status === 0 ? 'PDF: ' + pdf : 'falló la impresión, HTML en ' + interim);
