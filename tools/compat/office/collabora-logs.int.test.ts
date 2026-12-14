// Le jeton d'édition est dans l'adresse de chaque demande WOPI : après un refus de l'hôte, Collabora ne
// doit pas l'écrire dans son journal, ni le nom du fichier (docs/securite/office.md).
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestCollabora, type TestCollabora } from './collabora.ts';

const FILE_NAME = 'confidentiel-licenciements.txt';

/** Faux hôte WOPI : il accepte tout, sauf l'opération que le test lui dit de refuser. */
interface Refusal {
  operation: 'open' | 'save';
  status: number;
}
let refusal: Refusal;
let refused: string[] = [];

function operationOf(req: IncomingMessage): string {
  const contents = req.url?.split('?')[0]?.endsWith('/contents') === true;
  if (req.method === 'GET') return contents ? 'read' : 'open';
  return contents ? 'save' : 'lock';
}

let host: Server;
let collabora: TestCollabora | undefined;
let wopiUrl = '';

beforeAll(async () => {
  host = createServer((req, res) => {
    const operation = operationOf(req);
    req.resume();
    req.on('end', () => {
      if (operation === refusal.operation) {
        refused.push(operation);
        res.writeHead(refusal.status, { 'content-type': 'application/problem+json' });
        res.end('{"title":"Refus"}');
      } else if (operation === 'open') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            ...{ BaseFileName: FILE_NAME, Size: 5, OwnerId: 'o', UserId: 'u', Version: '1' },
            ...{ UserFriendlyName: 'Alice', UserCanWrite: true, SupportsUpdate: true },
            SupportsLocks: true,
          }),
        );
      } else if (operation === 'read') res.end('texte');
      else res.end();
    });
  });
  await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve));
  wopiUrl = `http://127.0.0.1:${String((host.address() as AddressInfo).port)}`;
  collabora = await startTestCollabora(wopiUrl);
});

afterAll(async () => {
  collabora?.stop();
  await new Promise((resolve) => host.close(resolve));
});

/** Ouvre un document comme le fait la page de l'éditeur, puis l'enregistre si l'ouverture aboutit. */
async function editOnce(editor: TestCollabora, token: string): Promise<void> {
  const src = `${wopiUrl}/wopi/files/${randomBytes(8).toString('hex')}`;
  const query = `access_token=${token}&access_token_ttl=0`;
  const socket = new WebSocket(
    `${editor.url.replace('http', 'ws')}/cool/ws?WOPISrc=${encodeURIComponent(src)}&${query}`,
  );
  socket.addEventListener('message', ({ data }) => {
    if (typeof data !== 'string' || !data.startsWith('status:')) return;
    // Une personne peut demander elle-même un journal plus bavard : sans effet, ici aussi.
    socket.send('loggingleveloverride warning');
    socket.send('save dontTerminateEdit=1 dontSaveIfUnmodified=0');
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', reject);
  });
  socket.send('coolclient 0.1 1 0');
  socket.send(`load url=${encodeURIComponent(`${src}?${query}`)} lang=fr`);
  await expect.poll(() => refused.length, { timeout: 60_000 }).toBeGreaterThan(0);
  await delay(500);
  socket.close();
  // Document abandonné sans être enregistré : c'est là que Collabora décrit son état interne.
  await delay(5000);
}

describe('Collabora logs after a refusal by the WOPI host', () => {
  it.each(
    (['open', 'save'] as const).flatMap((operation) =>
      [404, 409, 428, 500].map((status) => ({ operation, status })),
    ),
  )('$operation refused with $status: neither the token nor the file name', async (next) => {
    refusal = next;
    refused = [];
    const token = randomBytes(32).toString('base64url');
    if (collabora === undefined) throw new Error('Collabora absent');
    await editOnce(collabora, token);
    expect(refused).toContain(next.operation);
    const logs = collabora.logs();
    // Témoin : sans lui, un journal vide ou celui d'un autre conteneur ferait passer le test.
    expect(logs).toContain(`Ready to accept connections on port ${new URL(collabora.url).port}`);
    // Comparés en booléens, pour que l'échec n'imprime pas le journal.
    expect({ token: logs.includes(token), name: logs.includes('confidentiel') }).toEqual({
      token: false,
      name: false,
    });
  });
});
