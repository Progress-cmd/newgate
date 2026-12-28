// Visionneuse dans la répétition de restauration (D-94, D-95) : les contrôles après restauration, à travers le
// vrai Traefik. Octets servis sur ticket, refus, routes de l'hôte de contenu, en-têtes de /v/, /m/ et /a/ du
// webmail, débit par adresse, mémoire de web, et journaux sans trace ni ticket. Docker et la stack sont donnés
// par rehearse.ts ; les parties pures sont dans viewer.ts.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { checkViewerResponse } from '../../images/checks.ts';
import { delivery, MAIL_DOMAIN, sha256 } from './mail.ts';
import { EDGE_NETWORK, REHEARSAL_HOSTS } from './scenario.ts';
import { SCAN_SAMPLES } from './scan.ts';
import {
  accessLogProblems,
  CONTENT_PROBES,
  foreignTicket,
  hstsProblems,
  restartProblems,
  type ContainerState,
  labelErrors,
  tamperedTicket,
  ticketOfUrl,
  VIEWER_SAMPLES,
} from './viewer.ts';

export interface EdgeResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  /** Noms et valeurs tels que reçus : un en-tête répété s'y voit deux fois. */
  rawHeaders: string[];
  body: Buffer;
}

export interface ViewerEnv {
  /** Demande à travers Traefik ; le chemin part tel quel. */
  https(
    host: string,
    method: string,
    path: string,
    opts?: { headers?: Record<string, string>; body?: string },
  ): Promise<EdgeResponse>;
  token(user: 'alice' | 'bob'): Promise<string>;
  /** Jeton de carol, qui a une boîte mail. */
  mailToken(): Promise<string>;
  nodeId(token: string, name: string): Promise<string>;
  sql(query: string): string;
  run(command: string, args: readonly string[]): { stdout: string; stderr: string };
  /** Message remis à l'entrée 25 de Traefik par un voisin ; rend les réponses SMTP. */
  deliver(lines: string[]): string[];
  summary: string[];
  /** traefik.hstsSeconds de l'instance. */
  hstsSeconds: number;
  fail(message: string): never;
}

const { content, app } = REHEARSAL_HOSTS;
const REPO = join(import.meta.dirname, '..', '..', '..');

function expect(env: ViewerEnv, what: string, ok: boolean, detail = ''): void {
  if (!ok) env.fail(`visionneuse : ${what}${detail === '' ? '' : ` (${detail})`}`);
}

const header = (res: EdgeResponse, name: string): string => String(res.headers[name] ?? '');

/** Comme la page : origine opaque, lecture par script, ticket en en-tête. */
const readBytes = (
  env: ViewerEnv,
  ticket: string | null,
  extra: Record<string, string> = {},
  host = content,
): Promise<EdgeResponse> =>
  env.https(host, 'GET', '/d', {
    headers: {
      origin: 'null',
      'sec-fetch-dest': 'empty',
      ...(ticket === null ? {} : { authorization: `Ticket ${ticket}` }),
      ...extra,
    },
  });

/** `POST …/preview` sur l'hôte de l'appli. */
const askPreview = (env: ViewerEnv, token: string, nodeId: string): Promise<EdgeResponse> =>
  env.https(app, 'POST', `/api/v1/drive/nodes/${nodeId}/preview`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
  });

async function ticketFor(
  env: ViewerEnv,
  nodeId: string,
  seen: string[],
  wanted: 'pdf' | 'text' = 'pdf',
): Promise<string> {
  const res = await askPreview(env, await env.token('alice'), nodeId);
  expect(env, 'ticket d’aperçu refusé', res.status === 200, String(res.status));
  const { kind, url } = JSON.parse(res.body.toString()) as { kind: string; url: string };
  expect(
    env,
    'adresse d’aperçu inattendue',
    kind === wanted && url.startsWith(`https://${content}/v/${wanted}.html#t=`),
  );
  const ticket = ticketOfUrl(url);
  seen.push(ticket);
  return ticket;
}

async function checkBytes(env: ViewerEnv, ticket: string): Promise<void> {
  const file = VIEWER_SAMPLES.pdf.bytes;
  const preflight = await env.https(content, 'OPTIONS', '/d', {
    headers: {
      origin: 'null',
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'authorization,range',
    },
  });
  expect(
    env,
    'requête préalable',
    preflight.status === 204 &&
      header(preflight, 'access-control-allow-origin') === '*' &&
      header(preflight, 'access-control-allow-headers') === 'authorization, range',
    String(preflight.status),
  );

  const whole = await readBytes(env, ticket);
  expect(env, 'lecture entière', whole.status === 200, String(whole.status));
  expect(env, 'octets différents', sha256(whole.body) === sha256(file));
  const exposed = header(whole, 'access-control-expose-headers');
  expect(
    env,
    'en-têtes CORS perdus au proxy',
    header(whole, 'access-control-allow-origin') === '*' &&
      ['content-length', 'content-range', 'accept-ranges'].every((h) => exposed.includes(h)) &&
      header(whole, 'accept-ranges') === 'bytes' &&
      header(whole, 'content-length') === String(file.length),
  );
  expect(
    env,
    'en-têtes de sécurité de /d',
    header(whole, 'content-type') === 'application/pdf' &&
      header(whole, 'x-content-type-options') === 'nosniff' &&
      header(whole, 'content-security-policy') === "sandbox; default-src 'none'" &&
      header(whole, 'cache-control') === 'no-store',
  );
  const hsts = hstsProblems('/d', whole.rawHeaders, env.hstsSeconds);
  expect(env, 'HSTS de /d', hsts.length === 0, hsts.join(' ; '));

  const step = Math.ceil(file.length / 3);
  const parts: Buffer[] = [];
  for (let start = 0; start < file.length; start += step) {
    const end = Math.min(start + step, file.length) - 1;
    const part = await readBytes(env, ticket, { range: `bytes=${String(start)}-${String(end)}` });
    expect(
      env,
      'plage',
      part.status === 206 &&
        header(part, 'content-range') ===
          `bytes ${String(start)}-${String(end)}/${String(file.length)}` &&
        header(part, 'access-control-allow-origin') === '*',
      `${String(part.status)} ${header(part, 'content-range')}`,
    );
    parts.push(part.body);
  }
  expect(env, 'plages différentes du fichier', sha256(Buffer.concat(parts)) === sha256(file));
  env.summary.push(
    `- aperçu : ticket d’un PDF passé en en-tête, ${String(file.length)} octets identiques (SHA-256), en entier et en ${String(parts.length)} plages ; requête préalable 204 ; en-têtes CORS conservés`,
  );
}

/**
 * L'empreinte porte sur le ticket entier : changer le préfixe d'un ticket émis donnerait 404 même sans
 * cloisonnement. Une ligne valide du tenant d'Alice reçoit donc l'empreinte d'un ticket préfixé de celui de Bob.
 */
async function checkForeignRow(
  env: ViewerEnv,
  ticket: string,
  alpha: string,
  beta: string,
): Promise<void> {
  const secret = randomBytes(32).toString('base64url');
  const own = foreignTicket(`x.${secret}`, alpha);
  const foreign = foreignTicket(own, beta);
  const digest = (value: string) => `decode('${sha256(Buffer.from(value))}', 'hex')`;
  env.sql(
    `insert into drive.download_tickets (tenant_id, ticket_hash, user_id, node_id, blob_id, purpose, expires_at)
     select tenant_id, ${digest(foreign)}, user_id, node_id, blob_id, purpose, expires_at
       from drive.download_tickets where tenant_id = '${alpha}' and ticket_hash = ${digest(ticket)}`,
  );
  const refused = await readBytes(env, foreign);
  expect(env, 'ligne d’un autre tenant', refused.status === 404, String(refused.status));
  // Les autres contrôles refuseraient aussi : seul le décompte dit si la ligne a été vue.
  const uses = env.sql(
    `select uses from drive.download_tickets where ticket_hash = ${digest(foreign)}`,
  );
  expect(env, 'ligne d’un autre tenant vue à travers le cloisonnement', uses === '0', uses);
  env.sql(
    `update drive.download_tickets set ticket_hash = ${digest(own)} where ticket_hash = ${digest(foreign)}`,
  );
  const witness = await readBytes(env, own);
  expect(env, 'témoin de la ligne ajoutée', witness.status === 200, String(witness.status));
}

async function checkRefusals(env: ViewerEnv, nodeId: string, ticket: string): Promise<void> {
  const [alpha, beta] = [VIEWER_SAMPLES.pdf.name, 'analyse-sain-bob.txt'].map((name) =>
    env.sql(`select tenant_id from drive.nodes where name = '${name}'`),
  );
  expect(env, 'deux tenants distincts', alpha !== beta && ticket.startsWith(`${alpha ?? ''}.`));
  const refused: [string, Promise<EdgeResponse>][] = [
    ['ticket absent', readBytes(env, null)],
    ['ticket falsifié', readBytes(env, tamperedTicket(ticket))],
    [
      'navigation (Sec-Fetch-Dest: document)',
      readBytes(env, ticket, { 'sec-fetch-dest': 'document' }),
    ],
    ['aperçu demandé par un autre tenant', askPreview(env, await env.token('bob'), nodeId)],
  ];
  for (const [what, answer] of refused) {
    const res = await answer;
    expect(env, what, res.status === 404, `${String(res.status)} au lieu de 404`);
  }

  await checkForeignRow(env, ticket, alpha ?? '', beta ?? '');

  // Devenu infecté après l'émission : le ticket ne sert plus, puis sert de nouveau une fois remis sain. Le type
  // reconnu est retiré avec le statut, comme à une vraie détection : que le statut seul suffise est prouvé par le
  // test unitaire de previewKind.
  const blob = env.sql(`select blob_id from drive.nodes where name = '${VIEWER_SAMPLES.pdf.name}'`);
  env.sql(
    `update drive.blobs set scan_status = 'infected', scan_signature = 'NewGate.Test.Later', media_type = null, media_pixels = null where blob_id = '${blob}'`,
  );
  const late = await readBytes(env, ticket);
  const again = await askPreview(env, await env.token('alice'), nodeId);
  env.sql(
    `update drive.blobs set scan_status = 'clean', scan_signature = null, media_type = 'application/pdf' where blob_id = '${blob}'`,
  );
  expect(env, 'infecté après l’émission', late.status === 404, String(late.status));
  expect(env, 'nouveau ticket d’un infecté', again.status === 409, String(again.status));
  const back = await readBytes(env, ticket);
  expect(env, 'témoin après remise en état', back.status === 200, String(back.status));

  const token = await env.token('alice');
  for (const [name, status, problem] of [
    [SCAN_SAMPLES.find((s) => s.kind === 'eicar')?.name ?? '', 409, '/problems/file-infected'],
    [VIEWER_SAMPLES.binary.name, 422, '/problems/preview-unavailable'],
  ] as const) {
    const res = await askPreview(env, token, await env.nodeId(token, name));
    expect(
      env,
      `ticket pour « ${name} »`,
      res.status === status && res.body.toString().includes(problem),
      `${String(res.status)} au lieu de ${String(status)}`,
    );
  }
  env.summary.push(
    '- aperçu refusé (404) : ticket absent, falsifié, ligne d’un autre tenant répondant à l’empreinte du ticket présenté (non décomptée ; témoin 200 au préfixe de son tenant), navigation directe, fichier devenu infecté après l’émission ; aucun ticket pour l’EICAR (409) ni pour un fichier sans aperçu (422)',
  );
}

/** Un SVG n'est jamais dessiné : ses octets partent comme du texte, pour la page de texte (D-127). */
async function checkSource(env: ViewerEnv, seen: string[]): Promise<void> {
  const { name, bytes } = VIEWER_SAMPLES.svg;
  const nodeId = await env.nodeId(await env.token('alice'), name);
  const res = await readBytes(env, await ticketFor(env, nodeId, seen, 'text'));
  expect(
    env,
    'SVG servi en texte',
    res.status === 200 &&
      header(res, 'content-type').startsWith('text/plain') &&
      header(res, 'x-content-type-options') === 'nosniff' &&
      header(res, 'content-security-policy') === "sandbox; default-src 'none'" &&
      sha256(res.body) === sha256(bytes),
    `${String(res.status)} ${header(res, 'content-type')}`,
  );
  env.summary.push('- aperçu : un SVG est servi en texte, octets identiques (SHA-256)');
}

async function checkRoutes(env: ViewerEnv, ticket: string): Promise<void> {
  const authorization = `Bearer ${await env.token('alice')}`;
  const wrong: string[] = [];
  for (const { method, path, status } of CONTENT_PROBES) {
    const res = await env.https(content, method, path, { headers: { authorization } });
    if (res.status !== status) wrong.push(`${method} ${path} : ${String(res.status)}`);
  }
  for (const path of ['/v/pdf.html', '/v/image.html', '/v/text.html']) {
    const res = await env.https(app, 'GET', path);
    if (res.status !== 404) wrong.push(`appli ${path} : ${String(res.status)}`);
  }
  const onApp = await readBytes(env, ticket, {}, app);
  if (
    onApp.body.includes(VIEWER_SAMPLES.pdf.bytes.subarray(0, 64)) ||
    header(onApp, 'content-type').startsWith('application/pdf')
  ) {
    wrong.push(`appli /d sert le fichier (${String(onApp.status)})`);
  }
  expect(env, 'routes', wrong.length === 0, wrong.join(' ; '));
  env.summary.push(
    `- hôte de contenu : OPTIONS /d → 204, ${String(CONTENT_PROBES.length - 1)} chemins envoyés bruts → 404 ; hôte de l’appli : /v/ → 404, /d ne sert pas le fichier (${String(onApp.status)})`,
  );
}

/** La CSP de apps/web/viewer-csp.ts, telle que l'image la construit, avec les origines de la répétition. */
function viewerCsp(env: ViewerEnv): string {
  const emitted = spawnSync(
    process.execPath,
    [join(REPO, 'apps', 'web', 'emit-csp.ts'), 'viewer'],
    { encoding: 'utf8' },
  );
  expect(env, 'emit-csp.ts', emitted.status === 0, emitted.stderr);
  return emitted.stdout
    .trim()
    .replaceAll('__NEWGATE_APP_ORIGIN__', `https://${app}`)
    .replaceAll('__NEWGATE_CONTENT_ORIGIN__', `https://${content}`);
}

async function checkHeaders(env: ViewerEnv): Promise<void> {
  const csp = viewerCsp(env);
  const html = (await env.https(content, 'GET', '/v/pdf.html')).body.toString();
  const script = /src="(\/v\/assets\/[^"]+\.js)"/.exec(html)?.[1];
  expect(env, 'script de la page', script !== undefined);
  const pages: [string, number][] = [
    ['/v/pdf.html', 200],
    ['/v/image.html', 200],
    ['/v/text.html', 200],
    [script ?? '', 200],
    ['/v/', 404],
    ['/v/absent.html', 404],
    ['/v/assets/absent.js', 404],
  ];
  const problems: string[] = [];
  for (const [path, status] of pages) {
    const res = await env.https(content, 'GET', path);
    const headers = Object.fromEntries(
      Object.entries(res.headers).map(([name, value]) => [name, String(value)]),
    );
    const check = checkViewerResponse(path, { status: res.status, headers }, status, csp);
    if (!check.ok) problems.push(`${check.name} : ${check.detail}`);
    problems.push(...hstsProblems(path, res.rawHeaders, env.hstsSeconds));
  }
  expect(env, 'en-têtes de /v/', problems.length === 0, problems.join(' ; '));
  env.summary.push(
    `- /v/ : CSP au caractère près sur ${String(pages.length)} réponses, erreurs comprises ; un seul Strict-Transport-Security (« max-age=${String(env.hstsSeconds)} »)`,
  );
}

const HTML_MARKER = 'Bonjour depuis le message HTML';

function htmlMessage(to: string, subject: string, attachment: Buffer): string {
  return [
    'From: Voisin <expediteur@externe.test>',
    `To: <${to}>`,
    `Subject: ${subject}`,
    `Message-ID: <${randomBytes(12).toString('hex')}@externe.test>`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="apercu"',
    '',
    '--apercu',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    `<p>${HTML_MARKER}</p>`,
    '--apercu',
    'Content-Type: application/octet-stream; name="piece.bin"',
    'Content-Disposition: attachment; filename="piece.bin"',
    'Content-Transfer-Encoding: base64',
    '',
    (attachment.toString('base64').match(/.{1,76}/g) ?? []).join('\r\n'),
    '--apercu--',
  ].join('\r\n');
}

/** Les messages et pièces jointes du webmail partagent l'hôte et le routeur de /d (D-77). */
async function checkMailContent(env: ViewerEnv, seen: string[]): Promise<void> {
  const to = `carol@${MAIL_DOMAIN}`;
  const subject = `contenu ${randomBytes(6).toString('hex')}`;
  const attachment = randomBytes(20_000);
  const replies = env.deliver(delivery(to, htmlMessage(to, subject, attachment)));
  expect(
    env,
    'message HTML refusé',
    replies.some((reply) => /^250 .*queued/i.test(reply)),
    replies.join(' | '),
  );

  const authorization = `Bearer ${await env.mailToken()}`;
  const read = async <T>(path: string): Promise<T> => {
    const res = await env.https(app, 'GET', `/api/v1${path}`, { headers: { authorization } });
    expect(env, `API ${path}`, res.status === 200, `${String(res.status)} ${res.body.toString()}`);
    return JSON.parse(res.body.toString()) as T;
  };
  let id: string | undefined;
  for (const deadline = Date.now() + 60_000; id === undefined;) {
    const { items } = await read<{ items: { id: string }[] }>('/email/mailboxes');
    for (const box of items) {
      const page = await read<{ items: { id: string; subject: string }[] }>(
        `/email/messages?mailbox=${encodeURIComponent(box.id)}`,
      );
      id ??= page.items.find((m) => m.subject === subject)?.id;
    }
    if (id !== undefined) break;
    expect(env, 'message HTML jamais reçu', Date.now() < deadline);
    await new Promise((r) => setTimeout(r, 2000));
  }
  const message = await read<{ html: { url: string } | null; attachments: { url: string }[] }>(
    `/email/messages/${encodeURIComponent(id)}`,
  );
  const [htmlUrl, partUrl] = [message.html?.url, message.attachments[0]?.url];
  expect(env, 'adresses du message', htmlUrl !== undefined && partUrl !== undefined);
  const paths = [htmlUrl ?? '', partUrl ?? ''].map((url) => {
    expect(env, 'message hors de l’hôte de contenu', new URL(url).host === content);
    seen.push(url.slice(url.indexOf('/', 'https://'.length) + 3));
    return new URL(url).pathname;
  });
  const [body, part] = [
    await env.https(content, 'GET', paths[0] ?? ''),
    await env.https(content, 'GET', paths[1] ?? ''),
  ];
  expect(env, '/m/', body.status === 200 && body.body.toString().includes(HTML_MARKER));
  expect(env, '/a/', part.status === 200 && sha256(part.body) === sha256(attachment));
  // Jamais envoyés à l'hôte de l'appli : son routeur journalise, et garderait le ticket.
  env.summary.push(
    '- webmail : message HTML (/m/) et pièce jointe (/a/) lus sur l’hôte de contenu',
  );
}

/** `count` demandes, `concurrency` à la fois ; rend les réponses. */
async function burst(
  count: number,
  concurrency: number,
  send: (i: number) => Promise<EdgeResponse>,
): Promise<EdgeResponse[]> {
  const answers: EdgeResponse[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < count) answers.push(await send(next++));
    }),
  );
  return answers;
}

const tally = (answers: readonly EdgeResponse[]): string => {
  const counts = new Map<number, number>();
  for (const { status } of answers) counts.set(status, (counts.get(status) ?? 0) + 1);
  return [...counts].map(([status, n]) => `${String(n)} × ${String(status)}`).join(', ');
};

/** Demandes d'une autre adresse : un conteneur voisin sur le réseau partagé, vers Traefik. */
const NEIGHBOUR_GET = `
const https = require('node:https');
const [host, count] = [process.env.HOST_NAME, Number(process.env.COUNT)];
const get = () => new Promise((done) => {
  https.request({ host: 'newgate-rehearsal-traefik', port: 8443, servername: host, path: '/v/pdf.html',
    rejectUnauthorized: false, headers: { host } }, (res) => { res.resume(); res.on('end', () => done(res.statusCode)); })
    .on('error', () => done(0)).end();
});
(async () => { const out = []; for (let i = 0; i < count; i++) out.push(await get()); console.log(JSON.stringify(out)); })();
`;

function neighbourStatuses(env: ViewerEnv, count: number): Promise<number[]> {
  const image = env.run('docker', ['inspect', '--format', '{{.Config.Image}}', 'newgate-core']);
  const child = spawn(
    'docker',
    [
      ...['run', '--rm', '--network', EDGE_NETWORK, '-e', `HOST_NAME=${content}`],
      ...['-e', `COUNT=${String(count)}`, '--entrypoint', 'node', image.stdout.trim()],
      ...['-e', NEIGHBOUR_GET],
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', () => {
      try {
        resolve(JSON.parse(output) as number[]);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });
}

/** Mémoire de web depuis son démarrage (cgroup v2) : pic et arrêts faute de mémoire. */
function webMemory(env: ViewerEnv): { peak: number; oomKills: number } {
  const out = env.run('docker', [
    ...['exec', 'newgate-web', 'sh', '-c'],
    'cat /sys/fs/cgroup/memory.peak /sys/fs/cgroup/memory.events',
  ]).stdout;
  return {
    peak: Number(out.split('\n')[0]),
    oomKills: Number(/^oom_kill (\d+)$/m.exec(out)?.[1] ?? Number.NaN),
  };
}

function webState(env: ViewerEnv): ContainerState {
  const [restarts, startedAt = ''] = env
    .run('docker', ['inspect', '--format', '{{.RestartCount}} {{.State.StartedAt}}', 'newgate-web'])
    .stdout.trim()
    .split(' ');
  return { restarts: Number(restarts), startedAt };
}

async function checkLoad(env: ViewerEnv, nodeId: string, seen: string[]): Promise<void> {
  const started = webState(env);
  // La lecture d'un PDF de 200 Mio en plages de 1 Mio : 201 demandes, chacune précédée de sa préalable.
  const ticket = await ticketFor(env, nodeId, seen);
  const reading = await burst(402, 8, (i) =>
    i % 2 === 0
      ? env.https(content, 'OPTIONS', '/d')
      : readBytes(env, ticket, { range: 'bytes=0-0' }),
  );
  expect(
    env,
    '402 demandes d’affilée',
    reading.every((r) => r.status === 204 || r.status === 206),
    tally(reading),
  );

  // Tous les fichiers des pages, compressés, 32 à la fois : la charge la plus lourde que web puisse voir d'eux.
  const assets = env
    .run('docker', ['exec', 'newgate-web', 'find', '/srv-viewer/assets', '-type', 'f'])
    .stdout.split('\n')
    .filter(Boolean)
    .map((file) => `/v${file.slice('/srv-viewer'.length)}`);
  const all = ['/v/pdf.html', '/v/image.html', '/v/text.html', ...assets];
  await new Promise((r) => setTimeout(r, 3000));
  const loaded = await burst(all.length, 32, (i) =>
    env.https(content, 'GET', all[i] ?? '', { headers: { 'accept-encoding': 'zstd, gzip' } }),
  );
  expect(
    env,
    'tous les fichiers des pages',
    loaded.every((r) => r.status === 200),
    tally(loaded),
  );

  // Au-delà de la rafale de /v/, avec un X-Forwarded-For différent à chaque demande : le compteur ne change pas.
  await new Promise((r) => setTimeout(r, 3000));
  const forged = (i: number) =>
    env.https(content, 'GET', '/v/pdf.html', {
      headers: { 'x-forwarded-for': `198.51.100.${String(i % 250)}, 203.0.113.${String(i % 199)}` },
    });
  const flood = await burst(900, 32, forged);
  expect(
    env,
    'dépassement du débit non refusé',
    flood.some((r) => r.status === 429) && flood.every((r) => [200, 429].includes(r.status)),
    tally(flood),
  );

  // Pendant que cette adresse est refusée, une autre ne l'est pas.
  const probe = { running: true };
  const neighbour = neighbourStatuses(env, 20).finally(() => (probe.running = false));
  const meanwhile: EdgeResponse[] = [];
  while (probe.running) meanwhile.push(...(await burst(64, 32, forged)));
  const other = await neighbour;
  expect(
    env,
    'seconde adresse touchée',
    other.length === 20 && other.every((s) => s === 200),
    other.join(),
  );
  expect(
    env,
    'première adresse',
    meanwhile.some((r) => r.status === 429),
    tally(meanwhile),
  );

  // Vers core : Traefik refuse aussi (son 429 n'a pas les en-têtes CORS de core). Chaque demande forge un
  // X-Forwarded-For différent : core ne refuse que s'il compte l'adresse réelle. Sa fenêtre d'une minute peut
  // tourner pendant une rafale : trois essais.
  let preflights: EdgeResponse[] = [];
  let byProxy = 0;
  let byCore = 0;
  for (let attempt = 0; attempt < 3 && (byProxy === 0 || byCore === 0); attempt++) {
    await new Promise((r) => setTimeout(r, 3000));
    preflights = await burst(2000, 64, (i) =>
      env.https(content, 'OPTIONS', '/d', {
        headers: { 'x-forwarded-for': `198.51.${String(100 + (i >> 8))}.${String(i % 256)}` },
      }),
    );
    const refused = preflights.filter((r) => r.status === 429);
    byProxy = refused.filter((r) => r.headers['access-control-allow-origin'] === undefined).length;
    byCore = refused.filter((r) => r.headers['access-control-allow-origin'] === '*').length;
  }
  expect(env, 'débit vers core non borné au proxy', byProxy > 0, tally(preflights));
  expect(env, 'core ne compte pas l’adresse réelle', byCore > 0, tally(preflights));
  // core compte à la minute : attendre qu'il laisse de nouveau passer cette adresse.
  for (const deadline = Date.now() + 90_000; ;) {
    await new Promise((r) => setTimeout(r, 3000));
    if ((await env.https(content, 'OPTIONS', '/d')).status === 204) break;
    expect(env, 'core refuse encore après 90 s', Date.now() < deadline);
  }

  // Après toutes les rafales, l'état du conteneur d'abord : un redémarrage remettrait oom_kill à zéro.
  const restarted = restartProblems(started, webState(env));
  expect(env, 'web redémarré pendant la charge', restarted.length === 0, restarted.join());
  const memory = webMemory(env);
  expect(env, 'web arrêté faute de mémoire', memory.oomKills === 0, String(memory.oomKills));

  env.summary.push(
    `- débit : 402 demandes d’affilée sans 429 ; au-delà de la rafale, /v/ refuse (${tally(flood)}), X-Forwarded-For forgé sans effet ; une seconde adresse passe (20 × 200) ; /d, X-Forwarded-For forgé à chaque demande : ${String(byProxy)} refus de Traefik et ${String(byCore)} de core sur 2000`,
    `- mémoire de web : pic ${(memory.peak / 1024 / 1024).toFixed(1)} Mio depuis son démarrage, mesuré après ${String(all.length)} fichiers compressés (32 à la fois) et toutes les rafales ; aucun arrêt faute de mémoire ni redémarrage`,
  );
}

const logsOf = (env: ViewerEnv, container: string): string => {
  const { stdout, stderr } = env.run('docker', ['logs', container]);
  return `${stdout}\n${stderr}`;
};

function checkLogs(env: ViewerEnv, seen: readonly string[]): void {
  const traefik = logsOf(env, 'newgate-rehearsal-traefik');
  const access = accessLogProblems(traefik, content);
  expect(env, 'journal d’accès de Traefik', access.length === 0, access.slice(0, 5).join(' ; '));
  // Témoin : l'erreur provoquée par checkErrorWitness est bien trouvée ; les autres sont des défauts.
  const errors = labelErrors(traefik);
  const labels = errors.filter((line) => !line.includes(ERROR_WITNESS));
  expect(env, 'témoin absent des erreurs de Traefik', errors.length > labels.length);
  expect(env, 'erreurs de Traefik', labels.length === 0, labels.slice(0, 5).join(' ; '));
  const core = logsOf(env, 'newgate-core');
  // Témoin : core journalise bien ces demandes (chemin seul), c'est ce journal qu'on fouille.
  expect(env, 'témoin absent du journal de core', core.includes('"url":"/d"'));
  for (const [name, logs] of [
    ['traefik', traefik],
    ['web', logsOf(env, 'newgate-web')],
    ['core', core],
  ] as const) {
    // Le secret seul suffit à trouver un ticket entier comme un ticket coupé après son tenant.
    const leaked = seen.filter((ticket) => logs.includes(ticket.slice(ticket.indexOf('.') + 1)));
    expect(env, `ticket dans le journal de ${name}`, leaked.length === 0, String(leaked.length));
  }
  env.summary.push(
    `- journaux : journal d’accès de Traefik actif (demandes à Keycloak), aucune demande à /d, /v/, /m/ ou /a/ ; aucune erreur sur newgate-content ni newgate-viewer (témoin : une erreur provoquée est trouvée) ; aucun des ${String(seen.length)} tickets chez Traefik, web ni core (journal de web sans témoin : il ne journalise aucune demande)`,
  );
}

const ERROR_WITNESS = 'newgate-viewer-witness';

/** Un routeur au middleware absent, le temps que Traefik s'en plaigne : la recherche d'erreurs a un témoin. */
async function provokeRouterError(env: ViewerEnv): Promise<void> {
  const image = env
    .run('docker', ['inspect', '--format', '{{.Config.Image}}', 'newgate-core'])
    .stdout.trim();
  const router = `traefik.http.routers.${ERROR_WITNESS}`;
  env.run('docker', [
    ...['run', '-d', '--name', ERROR_WITNESS, '--network', 'newgate-rehearsal-proxy'],
    ...['--label', 'traefik.enable=true', '--label', `${router}.rule=Host(\`witness.invalid\`)`],
    ...['--label', `${router}.entrypoints=private`],
    ...['--label', `${router}.middlewares=newgate-rehearsal-absent@docker`],
    ...['--label', `traefik.http.services.${ERROR_WITNESS}.loadbalancer.server.port=1`],
    ...['--entrypoint', 'node', image, '-e', 'setTimeout(() => {}, 60000)'],
  ]);
  try {
    const found = () =>
      labelErrors(logsOf(env, 'newgate-rehearsal-traefik')).some((l) => l.includes(ERROR_WITNESS));
    for (const deadline = Date.now() + 30_000; !found() && Date.now() < deadline;) {
      await new Promise((r) => setTimeout(r, 1000));
    }
  } finally {
    env.run('docker', ['rm', '-f', ERROR_WITNESS]);
  }
}

export async function checkViewer(env: ViewerEnv): Promise<void> {
  console.log('\n=== visionneuse à travers Traefik (D-94, D-95)');
  const seen: string[] = [];
  const nodeId = await env.nodeId(await env.token('alice'), VIEWER_SAMPLES.pdf.name);
  const ticket = await ticketFor(env, nodeId, seen);
  await checkBytes(env, ticket);
  await checkRefusals(env, nodeId, ticket);
  await checkSource(env, seen);
  await checkRoutes(env, ticket);
  await checkHeaders(env);
  await checkMailContent(env, seen);
  await checkLoad(env, nodeId, seen);
  await provokeRouterError(env);
  checkLogs(env, seen);
}
