// Spike tâche 2 (fait 13) : le GIF animé lu par fetch puis blob: reste-t-il animé ? Trois captures espacées de 250 ms.
// usage : node gif-check.mjs --pdfjs <dossier> --corpus <dossier> --browser chromium|firefox|webkit --out <dossier>
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startSpikeServer } from './server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i === -1 ? d : process.argv[i + 1]; };
const pw = createRequire(join(here, '../../../apps/web/package.json'))('@playwright/test');
const out = arg('out'); mkdirSync(out, { recursive: true });
const srv = await startSpikeServer({ pdfjsDir: arg('pdfjs'), viewerDir: here, corpusDir: arg('corpus'), appPort: 28090, contentPort: 28091 });
const browser = await pw[arg('browser')].launch();
const page = await (await browser.newContext({ viewport: { width: 900, height: 700 } })).newPage();
const q = new URLSearchParams({ run: 'g', file: 'animated.gif', variant: arg('variant', 'same'), type: 'img', o: '{"file":"animated.gif"}' });
await page.goto(`${srv.appOrigin}/app?${q}`);
await page.waitForSelector('html[data-done=true]', { state: 'attached', timeout: 20000 });
for (let i = 0; i < 6; i++) {
  await page.screenshot({ path: join(out, `${arg('browser')}-${arg('variant', 'same')}-gif-${i}.png`), clip: { x: 8, y: 8, width: 64, height: 64 } });
  await new Promise((r) => setTimeout(r, 170));
}
await browser.close(); srv.close(); process.exit(0);
