// Spike (retour de revue, tâche 2) : une navigation de l'onglet vers /v/ garde-t-elle l'origine réelle ?
// usage : node toplevel.mjs --pdfjs <dossier pdfjs-dist> --corpus <dossier> [--csp '<politique>'] [--browsers chromium,firefox,webkit]
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSpikeServer } from './server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i === -1 ? d : process.argv[i + 1]; };
const pw = createRequire(join(here, '../../../apps/web/package.json'))('@playwright/test');
const srv = await startSpikeServer({ pdfjsDir: arg('pdfjs'), viewerDir: here, corpusDir: arg('corpus'), appPort: 28090, contentPort: 28091, csp: arg('csp') });
for (const b of arg('browsers', 'chromium,firefox,webkit').split(',')) {
  const browser = await pw[b].launch();
  const page = await (await browser.newContext()).newPage();
  const seen = [];
  page.on('console', (m) => { if (m.text().startsWith('spike-env')) seen.push(m.text()); });
  // navigation de l'onglet (pas d'iframe), comme un lien collé dans la barre d'adresse
  await page.goto(`${srv.contentOrigin}/v/#t=x`).catch(() => {});
  await page.waitForTimeout(1500);
  console.log(JSON.stringify({ browser: b, cspSandbox: /sandbox /.test(arg('csp') ?? ''), seen }));
  await browser.close();
}
srv.close();
process.exit(0);
