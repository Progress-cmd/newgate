// Spike tâche 2 (faits 8, 12, 13) : rejoue la page de visionneuse sur Chromium, Firefox et WebKit.
// usage : node harness.mjs --pdfjs <dossier pdfjs-dist> --corpus <dossier> --files a.pdf,b.pdf [--type pdf|img]
//   [--browsers chromium,firefox,webkit] [--variants same,opaque] [--o '{"useWasm":false}'] [--throttle <Kio/s>]
//   [--out <dossier>] [--csp '<politique>'] [--wait <ms>]
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSpikeServer } from './server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i === -1 ? d : process.argv[i + 1]; };
const require = createRequire(join(here, '../../../apps/web/package.json'));
const pw = require('@playwright/test');

const pdfjsDir = arg('pdfjs'); const corpusDir = arg('corpus');
const files = arg('files').split(',');
const type = arg('type', 'pdf');
const browsers = arg('browsers', 'chromium,firefox,webkit').split(',');
const variants = arg('variants', 'same,opaque').split(',');
const opts = arg('o', '{}');
const out = arg('out', '/tmp/spike-out'); mkdirSync(out, { recursive: true });
const waitMs = Number(arg('wait', 60000));
const appPort = Number(arg('app-port', 28080)); const contentPort = Number(arg('content-port', 28081));

const srv = await startSpikeServer({ pdfjsDir, viewerDir: here, corpusDir, appPort, contentPort, csp: arg('csp'), throttleKBps: Number(arg('throttle', 0)) });
const results = [];
let n = 0; let preSeen = 0;
for (const b of browsers) {
  const browser = await pw[b].launch(b === 'webkit' && arg('ldpath') ? { env: { ...process.env, LD_LIBRARY_PATH: arg('ldpath') } } : {});
  for (const variant of variants) for (const file of files) {
    const run = `r${++n}`;
    const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
    const page = await ctx.newPage();
    const logs = [];
    page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) logs.push(`${m.type()}: ${m.text().slice(0, 400)} @${(m.location().url || '').replace(/https?:\/\/[^\/]+/, '')}:${m.location().lineNumber}`); });
    page.on('pageerror', (e) => logs.push(`pageerror: ${String(e.message).slice(0, 200)}`));
    const failedReq = [];
    page.on('requestfailed', (r) => failedReq.push(`${r.method()} ${r.url().replace(srv.contentOrigin, '').slice(0, 80)} ${r.failure()?.errorText}`));
    const t = Date.now();
    const q = new URLSearchParams({ run, file, variant, type, o: JSON.stringify({ ...JSON.parse(opts), file, waitMs: Math.min(waitMs, 40000) }) });
    await page.goto(`${srv.appOrigin}/app?${q}`);
    let done = true;
    try { await page.waitForSelector('html[data-done=true]', { state: 'attached', timeout: waitMs }); } catch (e) { done = false; logs.push('attente: ' + String(e.message).slice(0, 120)); }
    const msgs = JSON.parse((await page.getAttribute('html', 'data-spike').catch(() => null)) ?? '[]');
    const logRes = await (await fetch(`${srv.appOrigin}/__log?run=${run}`)).json();
    const pre = (await (await fetch(`${srv.appOrigin}/__log?run=inconnu`)).json()).log; const preNew = pre.slice(preSeen); preSeen = pre.length; logRes.log.push(...preNew);
    const slug = `${b}-${variant}-${file.replace(/[^A-Za-z0-9.-]/g, '_')}`;
    if (!arg('noshot')) await page.screenshot({ path: join(out, `${slug}.png`) });
    const get = (k) => msgs.find((m) => m.type === k)?.data;
    const doneMsg = get('done'); const err = get('error');
    const gets = logRes.log.filter((l) => l.method === 'GET'); const opt = logRes.log.filter((l) => l.method === 'OPTIONS');
    const lastByte = Math.max(0, ...gets.map((l) => (l.endedAt ?? 0) - t));
    const row = {
      browser: b, variant, file, ok: done && Boolean(doneMsg), error: err?.message ?? (done ? undefined : 'délai dépassé'),
      pages: doneMsg?.pages, firstPage: doneMsg?.firstPage, loadedMs: get('loaded')?.ms, totalMs: Date.now() - t, lastByteMs: lastByte || undefined,
      origin: doneMsg?.env?.origin ?? err?.env?.origin, hashLeft: (doneMsg?.env ?? err?.env)?.hashAfterRead,
      violations: dedupe(doneMsg?.violations ?? err?.violations ?? []),
      requests: { get: gets.length, options: opt.length, withAuth: logRes.log.filter((l) => l.method === 'GET' && l.auth).length, ranges: gets.filter((l) => l.range).length, maxInflight: logRes.maxInflight, refused: logRes.log.filter((l) => l.refused).length, dest: [...new Set(logRes.log.map((l) => l.dest))], site: [...new Set(logRes.log.map((l) => l.site))], referer: [...new Set(gets.map((l) => l.referer))] },
      image: doneMsg?.kind === 'image' ? doneMsg : undefined, extra: doneMsg ? { rendered: doneMsg.rendered, askedPassword: doneMsg.askedPassword, attachments: doneMsg.attachments, version: doneMsg.version } : undefined,
      console: logs.slice(0, 20), failedReq: failedReq.slice(0, 4),
    };
    results.push(row);
    console.log(JSON.stringify(row));
    await ctx.close();
  }
  await browser.close();
}
writeFileSync(join(out, `results-${Date.now()}.json`), JSON.stringify(results, null, 1));
srv.close();
process.exit(0);

function dedupe(v) { const m = new Map(); for (const x of v) { const k = `${x.directive}|${x.blocked}|${x.source}`; m.set(k, (m.get(k) ?? 0) + 1); } return [...m].map(([k, c]) => `${k} x${c}`); }
