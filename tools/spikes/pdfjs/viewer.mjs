// Spike tâche 2 : visionneuse minimale (PDFViewer, EventBus, PDFLinkService). Rapporte à la fenêtre parente.
const t0 = performance.now();
const params = new URLSearchParams(location.hash.slice(1));
const ticket = params.get('t');
const type = params.get('type') ?? 'pdf';
const opts = JSON.parse(params.get('o') ?? '{}');
history.replaceState(null, '', location.pathname); // le ticket quitte l'adresse dès sa lecture
const report = (kind, data) => parent.postMessage({ spike: true, type: kind, data }, '*');

const violations = [];
document.addEventListener('securitypolicyviolation', (e) => {
  violations.push({ directive: e.effectiveDirective, blocked: e.blockedURI, source: e.sourceFile?.split('/').pop(), line: e.lineNumber, sample: e.sample?.slice(0, 40) });
});
const env = { origin: self.origin, urlOrigin: location.origin, opaque: self.origin === 'null', hashAfterRead: location.hash, inFrame: parent !== window };
console.info("spike-env", JSON.stringify({ origin: self.origin, inFrame: parent !== window }));
const auth = { Authorization: `Ticket ${ticket}` };
const dUrl = new URL('/d', location.href).href;
const finish = (extra) => report('done', { ...extra, env, violations, ms: Math.round(performance.now() - t0) });
const fail = (e) => { report('error', { message: String(e?.message ?? e).slice(0, 300), name: e?.name, env, violations }); };
addEventListener('error', (e) => report('page-error', { message: String(e.message).slice(0, 200) }));
addEventListener('unhandledrejection', (e) => report('page-error', { message: 'rejet : ' + String(e.reason?.message ?? e.reason).slice(0, 200) }));

async function inkRatio(canvas) {
  const w = canvas.width, h = canvas.height, step = Math.max(1, Math.floor(Math.min(w, h) / 200));
  const d = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  let ink = 0, n = 0;
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) { const i = (y * w + x) * 4; n++; if (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245) ink++; }
  return Number((ink / n).toFixed(3));
}

async function showPdf() {
  const pdfjsLib = await import('./pdf.mjs');
  globalThis.pdfjsLib = pdfjsLib;
  const { EventBus, PDFLinkService, PDFViewer } = await import('./pdf_viewer.mjs');
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.mjs', location.href).href;
  const container = document.getElementById('container');
  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus, externalLinkTarget: 2, externalLinkRel: 'noopener noreferrer' });
  const viewer = new PDFViewer({ container, viewer: document.getElementById('viewer'), eventBus, linkService, annotationMode: pdfjsLib.AnnotationMode.ENABLE, enableScripting: false });
  linkService.setViewer(viewer);
  const base = new URL('.', location.href).href;
  const task = pdfjsLib.getDocument({
    url: dUrl, httpHeaders: auth, withCredentials: false,
    isEvalSupported: false, enableXfa: false, useWasm: opts.useWasm ?? false,
    cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/', iccUrl: base + 'iccs/', wasmUrl: base + 'wasm/',
    rangeChunkSize: opts.rangeChunkSize ?? 1 << 20, disableFontFace: opts.disableFontFace ?? false, useSystemFonts: opts.useSystemFonts, disableAutoFetch: opts.disableAutoFetch ?? false, disableStream: opts.disableStream ?? false,
  });
  let askedPassword = 0;
  task.onPassword = (cb, reason) => { askedPassword++; if (opts.password && askedPassword === 1) cb(opts.password); else task.destroy(); };
  let first = null, rendered = 0;
  eventBus.on('pagerendered', async (e) => {
    rendered++;
    if (first === null) { first = { ms: Math.round(performance.now() - t0), page: e.pageNumber, ink: await inkRatio(e.source.canvas ?? e.source.div.querySelector('canvas')) }; report('first-page', first); }
  });
  const pdf = await task.promise;
  report('loaded', { pages: pdf.numPages, ms: Math.round(performance.now() - t0), fingerprints: pdf.fingerprints?.[0]?.slice(0, 8) });
  viewer.setDocument(pdf); linkService.setDocument(pdf);
  const attachments = await pdf.getAttachments?.();
  await new Promise((r) => { const iv = setInterval(() => { if (first !== null) { clearInterval(iv); r(); } }, 50); setTimeout(() => { clearInterval(iv); r(); }, opts.waitMs ?? 20000); });
  await new Promise((r) => setTimeout(r, opts.settleMs ?? 1500));
  const loaded = pdf.loadingTask?.destroyed;
  finish({ kind: 'pdf', pages: pdf.numPages, firstPage: first, rendered, askedPassword, attachments: attachments ? Object.keys(attachments).length : 0, destroyed: Boolean(loaded), version: pdfjsLib.version, workerFake: !!pdfjsLib.PDFWorker?.isWorkerDisabled });
}

async function showImage() {
  const r = await fetch(dUrl, { headers: auth, credentials: 'omit' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const blob = await r.blob();
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.src = url;
  await img.decode();
  document.getElementById('imgbox').append(img);
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  const px = (x, y) => Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3));
  const info = { kind: 'image', blobType: blob.type, bytes: blob.size, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, topLeft: px(1, 1), topRight: px(c.width - 2, 1), bottomLeft: px(1, c.height - 2), cssOrientation: getComputedStyle(img).imageOrientation };
  if ((opts.file ?? '').endsWith('.gif') || type === 'gif') {
    const sample = () => { g.clearRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0); return px(10, 10).join(','); };
    const seen = new Set([sample()]);
    for (let i = 0; i < 8; i++) { await new Promise((rs) => setTimeout(rs, 120)); seen.add(sample()); }
    info.gifColorsSeen = seen.size;
  }
  finish(info);
}

try {
  if (parent === window) throw new Error('hors cadre');
  await (type === 'pdf' ? showPdf() : showImage());
} catch (e) { fail(e); }
