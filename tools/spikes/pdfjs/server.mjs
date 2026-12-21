// Spike tâche 2 (faits 8, 12, 13) : deux origines locales. « Appli » (127.0.0.1) porte une iframe vers
// « contenu » (localhost), qui sert la page de visionneuse sous /v/ (CSP de D-95) et les octets sous /d
// (ticket dans l'en-tête Authorization). Journalise chaque requête de /d. Jetable.
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const MIME = {
  '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.icc': 'application/octet-stream', '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function startSpikeServer({ pdfjsDir, viewerDir, corpusDir, appPort, contentPort, csp, throttleKBps = 0, minified = true }) {
  const logs = new Map(); // run -> entrées
  const inflight = new Map(); // run -> { now, max }
  const appOrigin = `http://127.0.0.1:${appPort}`;
  const contentOrigin = `http://localhost:${contentPort}`;
  const cspValue = (csp ?? defaultCsp(contentOrigin, appOrigin)).replaceAll('<origine>', contentOrigin).replaceAll('<appli>', appOrigin);

  const pdfName = minified ? 'pdf.min.mjs' : 'pdf.mjs';
  const workerName = minified ? 'pdf.worker.min.mjs' : 'pdf.worker.mjs';
  const staticMap = (rel) => {
    if (rel === 'pdf.mjs') return join(pdfjsDir, 'build', pdfName);
    if (rel === 'pdf.worker.mjs') return join(pdfjsDir, 'build', workerName);
    if (rel === 'pdf_viewer.mjs' || rel === 'pdf_viewer.css') return join(pdfjsDir, 'web', rel);
    if (/^(cmaps|standard_fonts|iccs|wasm)\//.test(rel)) return join(pdfjsDir, rel);
    if (rel.startsWith('images/')) return join(pdfjsDir, 'web', rel);
    if (/^viewer\.(html|mjs|css)$/.test(rel)) return join(viewerDir, rel);
    return null;
  };

  const contentServer = createServer(async (req, res) => {
    const url = new URL(req.url, contentOrigin);
    const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type' };
    if (url.pathname.startsWith('/v/')) {
      const rel = url.pathname.slice(3) || 'viewer.html';
      const file = staticMap(rel === '' ? 'viewer.html' : rel);
      if (!file) { res.writeHead(404, { 'content-security-policy': cspValue, 'referrer-policy': 'no-referrer' }).end(); return; }
      let st; try { st = statSync(file); } catch { res.writeHead(404, { 'content-security-policy': cspValue, 'referrer-policy': 'no-referrer' }).end(); return; }
      res.writeHead(200, {
        ...cors, 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'content-length': st.size,
        'content-security-policy': cspValue, 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
      });
      createReadStream(file).pipe(res);
      return;
    }
    if (url.pathname === '/d') {
      const auth = req.headers.authorization ?? '';
      const m = /^Ticket T\.([A-Za-z0-9_-]+)\.(.+)$/.exec(auth);
      const run = m?.[1] ?? 'inconnu';
      const entry = { t: Date.now(), method: req.method, auth: Boolean(m), range: req.headers.range ?? null, dest: req.headers['sec-fetch-dest'] ?? null, mode: req.headers['sec-fetch-mode'] ?? null, site: req.headers['sec-fetch-site'] ?? null, origin: req.headers.origin ?? null, referer: req.headers.referer ?? null, url: req.url };
      if (!logs.has(run)) logs.set(run, []);
      logs.get(run).push(entry);
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { ...cors, 'access-control-allow-headers': 'authorization, range', 'access-control-allow-methods': 'GET', 'access-control-max-age': '600' }).end();
        return;
      }
      if (!m) { res.writeHead(404, cors).end(); return; }
      if (entry.dest && entry.dest !== 'empty') { entry.refused = true; res.writeHead(404, cors).end(); return; }
      const file = join(corpusDir, m[2]);
      let st; try { st = statSync(file); } catch { res.writeHead(404, cors).end(); return; }
      let start = 0, end = st.size - 1, status = 200;
      const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
      if (r) { status = 206; if (r[1] === '') { start = Math.max(0, st.size - Number(r[2])); } else { start = Number(r[1]); if (r[2] !== '') end = Math.min(end, Number(r[2])); } }
      const h = {
        ...cors, 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'content-length': end - start + 1, 'accept-ranges': 'bytes',
        'content-disposition': 'inline', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'cross-origin-resource-policy': 'same-origin',
        'content-security-policy': "sandbox; default-src 'none'", 'referrer-policy': 'no-referrer',
      };
      if (status === 206) h['content-range'] = `bytes ${start}-${end}/${st.size}`;
      res.writeHead(status, h);
      const c = inflight.get(run) ?? { now: 0, max: 0 }; c.now++; c.max = Math.max(c.max, c.now); inflight.set(run, c);
      entry.inflightAtStart = c.now;
      const done = () => { c.now--; entry.endedAt = Date.now(); };
      res.on('close', done);
      const stream = createReadStream(file, { start, end, highWaterMark: 64 * 1024 });
      let sent = 0;
      for await (const chunk of stream) {
        if (res.destroyed) break;
        if (!res.write(chunk)) await new Promise((rs) => res.once('drain', rs));
        sent += chunk.length;
        if (throttleKBps > 0) await sleep((chunk.length / (throttleKBps * 1024)) * 1000);
      }
      entry.sent = sent;
      res.end();
      return;
    }
    res.writeHead(404).end();
  });

  const appServer = createServer((req, res) => {
    const url = new URL(req.url, appOrigin);
    if (url.pathname === '/__log') {
      const run = url.searchParams.get('run');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ log: logs.get(run) ?? [], maxInflight: inflight.get(run)?.max ?? 0 }));
      return;
    }
    if (url.pathname === '/app') {
      const variant = url.searchParams.get('variant') ?? 'same';
      const sandbox = variant === 'opaque'
        ? 'allow-scripts allow-popups allow-popups-to-escape-sandbox'
        : 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox';
      const q = new URLSearchParams(url.search);
      const ticket = `T.${q.get('run')}.${q.get('file')}`;
      const frag = new URLSearchParams({ t: ticket, type: q.get('type') ?? 'pdf', o: q.get('o') ?? '{}' }).toString();
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>appli</title><script src="/app.js"></script></head><body><iframe id="v" sandbox="${sandbox}" src="${contentOrigin}/v/#${frag}" style="width:900px;height:700px;border:0"></iframe></body></html>`;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'none'; script-src 'self'; frame-src ${contentOrigin}; style-src 'unsafe-inline'`, 'origin-agent-cluster': '?1' }).end(html);
      return;
    }
    if (url.pathname === '/app.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(`window.__spike = []; window.__done = false;
addEventListener('message', (e) => { const v = document.getElementById('v'); if (e.source !== v.contentWindow) return; if (!e.data || e.data.spike !== true) return;
  window.__spike.push({ type: e.data.type, data: e.data.data, origin: e.origin, t: performance.now() }); document.documentElement.setAttribute('data-spike', JSON.stringify(window.__spike)); if (e.data.type === 'done' || e.data.type === 'error') { window.__done = true; document.documentElement.setAttribute('data-done', 'true'); } });`);
      return;
    }
    res.writeHead(404).end();
  });

  return new Promise((resolve) => {
    appServer.listen(appPort, '127.0.0.1', () => contentServer.listen(contentPort, '127.0.0.1', () => {
      resolve({ appOrigin, contentOrigin, csp: cspValue, logs, close: () => { appServer.close(); contentServer.close(); appServer.closeAllConnections?.(); contentServer.closeAllConnections?.(); } });
    }));
  });
}

export function defaultCsp(contentOrigin, appOrigin) {
  return `default-src 'none'; script-src 'self'; worker-src ${contentOrigin}/v/; connect-src 'self'; img-src 'self' blob: data:; style-src 'self'; font-src 'self'; frame-ancestors ${appOrigin}; base-uri 'none'; form-action 'none'; object-src 'none'`;
}
