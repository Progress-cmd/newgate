// Spike tâche 2 (fait 11) : position du premier marqueur SOF d'un JPEG, par lecture des segments.
// usage : node jpeg-sof.mjs <dossier ou fichiers…>
import { readdirSync, readSync, openSync, closeSync, statSync } from 'node:fs';
import { join } from 'node:path';

function analyse(path) {
  const fd = openSync(path, 'r');
  const head = Buffer.alloc(1 << 20);
  const n = readSync(fd, head, 0, head.length, 0);
  closeSync(fd);
  if (head[0] !== 0xff || head[1] !== 0xd8) return { path, error: 'pas un JPEG' };
  let pos = 2;
  const segs = [];
  while (pos + 4 <= n) {
    if (head[pos] !== 0xff) return { path, error: `marqueur attendu en ${pos}`, segs };
    const marker = head[pos + 1];
    if (marker === 0xff) { pos++; continue; }
    const len = head.readUInt16BE(pos + 2);
    const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    segs.push({ marker: marker.toString(16), at: pos, len });
    if (isSof) {
      return { path, sofAt: pos, sofEnd: pos + 4 + len, height: head.readUInt16BE(pos + 5), width: head.readUInt16BE(pos + 7), segs };
    }
    pos += 2 + len;
  }
  return { path, error: 'SOF au-delà de 1 Mio', segs };
}

const args = process.argv.slice(2);
const files = args.flatMap((a) => (statSync(a).isDirectory() ? readdirSync(a).map((f) => join(a, f)) : [a]));
const rows = files.map(analyse);
let over = 0;
for (const r of rows) {
  const big = (r.segs ?? []).filter((s) => s.len > 8192).map((s) => `${s.marker}:${s.len}`).join(' ');
  console.log(`${String(r.sofAt ?? r.error).padStart(8)}  ${r.width ?? '?'}x${r.height ?? '?'}  ${r.path.split('/').pop()}  ${big ? 'gros segments ' + big : ''}`);
  if (!r.sofAt || r.sofEnd > 65536) over++;
}
console.log(`${rows.length} fichiers, ${over} dont la fin du SOF dépasse 64 Kio`);
