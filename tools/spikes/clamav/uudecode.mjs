// Spike tâche 2 : décodeur uuencode minimal (uudecode absent du poste). usage : node uudecode.mjs <entrée.uu> <sortie>
import { readFileSync, writeFileSync } from 'node:fs';
const out = [];
for (const line of readFileSync(process.argv[2], 'latin1').split('\n')) {
  if (line.startsWith('begin ') || line === 'end' || line === '' || line === '`') continue;
  const n = (line.charCodeAt(0) - 32) & 63;
  const bytes = [];
  for (let i = 1; i + 3 < line.length + 3 && bytes.length < n; i += 4) {
    const c = [0, 1, 2, 3].map((k) => ((line.charCodeAt(i + k) || 32) - 32) & 63);
    bytes.push((c[0] << 2) | (c[1] >> 4), ((c[1] << 4) | (c[2] >> 2)) & 255, ((c[2] << 6) | c[3]) & 255);
  }
  out.push(...bytes.slice(0, n));
}
writeFileSync(process.argv[3], Buffer.from(out));
