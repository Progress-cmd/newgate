import { createServer, request as httpRequest, type Server } from 'node:http';
import { type AddressInfo, connect, type Socket } from 'node:net';
import { newId, parseTenantId } from '@newgate/platform';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OfficeSession } from '../application/office.ts';
import { isEditorSocket, registerEditorRelay } from './editor-relay.ts';
import { closeFrame, textFrame } from './websocket-frames.ts';

const WOPI_URL = 'http://core.test:3000';
const NODE = newId();
const TENANT = parseTenantId(newId());
const tokens = new Map<string, OfficeSession>();

let editor: Server;
let editorUrl = '';
/** Adresses reçues par l'éditeur, et ses connexions ouvertes. */
let received: string[] = [];
let opened: Socket[] = [];
let answer: 'accept' | 'refuse' | 'silent' = 'accept';
let app: FastifyInstance;
let port = 0;
let logs = '';
let withdrawn = new Set<string>();
let reduced = new Set<string>();
/** Octets reçus par l'éditeur, connexion par connexion. */
let sent: Buffer[] = [];
let broken = false;

const portOf = (server: Server) => (server.address() as AddressInfo).port;

function person(canWrite = true): { token: string; userId: string } {
  const userId = newId();
  const token = `${TENANT}.${'a'.repeat(7)}${newId()}`;
  tokens.set(token, { tenantId: TENANT, userId, nodeId: NODE, canWrite, tokenHash: 'x' });
  return { token, userId };
}

const src = (id = NODE, origin = WOPI_URL) =>
  `WOPISrc=${encodeURIComponent(`${origin}/wopi/files/${id}`)}`;
const address = (token: string) =>
  `/cool/ws?${src()}&access_token=${token}&access_token_ttl=1798500434948&permission=edit&no_auth_header=&ReconnectToken=5CA6&compat=`;

interface Opened {
  status: number;
  socket: Socket;
  /** Octets reçus après la réponse. */
  bytes(): Buffer;
  ended: Promise<void>;
}

function open(path: string, headers: Record<string, string> = {}): Promise<Opened> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      ...{ host: '127.0.0.1', port, path, agent: false },
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'x-essai': 'gardé', ...headers },
    });
    req.on('error', reject);
    req.on('response', (res) => {
      res.resume();
      resolve({
        ...{ status: res.statusCode ?? 0, socket: res.socket, bytes: () => Buffer.alloc(0) },
        ended: Promise.resolve(),
      });
    });
    req.on('upgrade', (res, socket, head) => {
      let bytes = head;
      socket.on('data', (chunk: Buffer) => (bytes = Buffer.concat([bytes, chunk])));
      socket.on('error', () => undefined);
      const ended = new Promise<void>((done) =>
        socket.on('close', () => {
          done();
        }),
      );
      resolve({ status: res.statusCode ?? 0, socket, bytes: () => bytes, ended });
    });
    req.end();
  });
}

beforeEach(async () => {
  received = [];
  opened = [];
  withdrawn = new Set();
  reduced = new Set();
  sent = [];
  broken = false;
  answer = 'accept';
  logs = '';
  editor = createServer();
  editor.on('upgrade', (req, socket: Socket) => {
    received.push(`${req.url ?? ''} ${String(req.headers['x-essai'])}`);
    opened.push(socket);
    socket.on('error', () => undefined);
    if (answer === 'silent') return;
    if (answer === 'refuse') {
      socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      return;
    }
    socket.write('HTTP/1.1 101 Switching\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    socket.write(textFrame('bonjour'));
    const at = sent.push(Buffer.alloc(0)) - 1;
    socket.on('data', (chunk: Buffer) => {
      sent[at] = Buffer.concat([sent[at] ?? Buffer.alloc(0), chunk]);
    });
  });
  await new Promise<void>((resolve) => editor.listen(0, '127.0.0.1', resolve));
  editorUrl = `http://127.0.0.1:${String(portOf(editor))}`;
  app = Fastify({
    logger: { level: 'trace', stream: { write: (line: string) => void (logs += line) } },
    http: { shouldUpgradeCallback: isEditorSocket },
  });
  app.get('/autre', () => ({ ok: true }));
  registerEditorRelay(app, {
    office: {
      resolve: (token, nodeId) => {
        const s = tokens.get(token);
        return Promise.resolve(s?.nodeId === nodeId && !withdrawn.has(s.userId) ? s : null);
      },
      mayStay: (s) =>
        broken
          ? Promise.reject(new Error('base absente'))
          : Promise.resolve(!withdrawn.has(s.userId) && !(s.canWrite && reduced.has(s.userId))),
    },
    editorUrl,
    wopiUrl: WOPI_URL,
    limits: { recheckMs: 50, openMs: 300, closeMs: 200 },
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  port = portOf(app.server);
});

afterEach(async () => {
  for (const socket of opened) socket.destroy();
  await app.close();
  await new Promise((resolve) => editor.close(resolve));
});

const HELLO = textFrame('bonjour');
/** Trame du navigateur, masque nul : la charge se lit telle quelle. */
const typed = (text: string) =>
  Buffer.concat([Buffer.from([0x81, 0x80 | text.length, 0, 0, 0, 0]), Buffer.from(text)]);
const notice = (kind: string) =>
  Buffer.concat([textFrame(`error: cmd=internal kind=${kind}`), closeFrame()]);

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('the relay of the editor connection', () => {
  it('carries both directions, and the request as it was', async () => {
    const { token } = person();
    const alice = await open(address(token));
    expect(alice.status).toBe(101);
    alice.socket.write(typed('texte'));
    await expect.poll(() => sent[0]).toEqual(typed('texte'));
    await expect.poll(() => alice.bytes()).toEqual(HELLO);
    expect(received).toEqual([`${address(token)} gardé`]);
    alice.socket.destroy();
    await expect.poll(() => opened[0]?.readableEnded).toBe(true);
  });

  it('tells and cuts who lost the right, closes in order for the editor, and spares the others', async () => {
    const alice = person();
    const carol = person();
    const [a, c] = [await open(address(alice.token)), await open(address(carol.token))];
    withdrawn.add(carol.userId);
    await c.ended;
    // Sans fermeture en règle, Collabora garderait la session quelques secondes, avec son jeton.
    await expect.poll(() => sent[1]).toEqual(closeFrame({ masked: true }));
    await expect.poll(() => opened[1]?.readableEnded).toBe(true);
    expect(c.bytes()).toEqual(Buffer.concat([HELLO, notice('accessrevoked')]));
    a.socket.write(typed('encore'));
    await expect.poll(() => sent[0]).toEqual(typed('encore'));
    expect(a.bytes()).toEqual(HELLO);
    expect((await open(address(carol.token))).status).toBe(403);
    expect(received).toHaveLength(2);
  });

  it('says so when the person may still read', async () => {
    const [writer, reader] = [person(), person(false)];
    const [w, r] = [await open(address(writer.token)), await open(address(reader.token))];
    reduced.add(writer.userId).add(reader.userId);
    await w.ended;
    expect(w.bytes()).toEqual(Buffer.concat([HELLO, notice('accessdowngraded')]));
    r.socket.write(typed('vu'));
    await expect.poll(() => sent[1]).toEqual(typed('vu'));
  });

  it('finishes the message under way before telling, and never waits long for it', async () => {
    const [carol, dave] = [person(), person()];
    const [c, d] = [await open(address(carol.token)), await open(address(dave.token))];
    const long = textFrame('x'.repeat(100));
    for (const socket of opened) socket.write(long.subarray(0, 40));
    await expect.poll(() => d.bytes().length).toBe(HELLO.length + 40);
    withdrawn.add(carol.userId).add(dave.userId);
    await expect.poll(() => sent[0]).toEqual(closeFrame({ masked: true }));
    // La fin du message, puis un autre, que la personne ne doit plus recevoir.
    opened[0]?.write(Buffer.concat([long.subarray(40), textFrame('secret')]));
    await Promise.all([c.ended, d.ended]);
    expect(c.bytes()).toEqual(Buffer.concat([HELLO, long, notice('accessrevoked')]));
    expect(d.bytes()).toEqual(Buffer.concat([HELLO, long.subarray(0, 40)]));
  });

  it('sends the editor nothing more once cut, half a message from the browser included', async () => {
    const carol = person();
    const c = await open(address(carol.token));
    c.socket.write(typed('coupé').subarray(0, 8));
    await expect.poll(() => sent[0]?.length).toBe(8);
    withdrawn.add(carol.userId);
    await c.ended;
    c.socket.write('suite');
    await expect.poll(() => opened[0]?.readableEnded).toBe(true);
    expect(sent[0]).toHaveLength(8);
  });

  it('closes in order for the editor even when a message was left open on purpose', async () => {
    const carol = person();
    const c = await open(address(carol.token));
    const fragment = Buffer.from([0x01, 0x81, 0, 0, 0, 0, 0x41]);
    c.socket.write(fragment);
    await expect.poll(() => sent[0]).toEqual(fragment);
    withdrawn.add(carol.userId);
    await c.ended;
    await expect
      .poll(() => sent[0])
      .toEqual(Buffer.concat([fragment, closeFrame({ masked: true })]));
  });

  it('goes at the pace of the slower side, and keeps nothing in memory', async () => {
    const [alice, dave] = [person(), person()];
    const a = await open(address(alice.token));
    const flood = Buffer.alloc(24 * 1024 * 1024);
    // Alice ne lit plus ; l'éditeur ne lit plus ce que tape Dave.
    a.socket.pause();
    opened[0]?.write(flood);
    const d = (await open(address(dave.token))).socket;
    opened[1]?.pause();
    d.write(flood);
    await pause(1_000);
    expect(opened[0]?.writableLength).toBeGreaterThan(flood.length / 2);
    expect(d.writableLength).toBeGreaterThan(flood.length / 2);
    a.socket.destroy();
    d.destroy();
  });

  /** Un relais qui ne relit jamais de lui-même, et dont chaque lecture attend une réponse. */
  async function patient(resolveOf: () => Promise<OfficeSession | null>) {
    const asked: ((stays: boolean) => void)[] = [];
    const slow = Fastify();
    const quick = registerEditorRelay(slow, {
      office: {
        resolve: resolveOf,
        mayStay: () => new Promise<boolean>((answered) => asked.push(answered)),
      },
      ...{ editorUrl, wopiUrl: WOPI_URL, limits: { recheckMs: 60_000, closeMs: 200 } },
    });
    await slow.listen({ host: '127.0.0.1', port: 0 });
    port = portOf(slow.server);
    return { slow, quick, asked };
  }

  it('rereads the rights at once when asked, and again when asked meanwhile', async () => {
    const { token } = person(false);
    const { slow, quick, asked } = await patient(() => Promise.resolve(tokens.get(token) ?? null));
    const c = await open(address(token));
    // À l'ouverture : un retrait a pu passer entre la lecture du jeton et l'entrée dans la liste.
    await expect.poll(() => asked.length).toBe(1);
    // Demandée pendant une lecture partie avant le retrait : elle ne doit pas être perdue.
    quick.recheck();
    asked[0]?.(true);
    await expect.poll(() => asked.length).toBe(2);
    asked[1]?.(false);
    await c.ended;
    expect(c.bytes()).toEqual(Buffer.concat([HELLO, notice('accessrevoked')]));
    await slow.close();
  });

  it('lets nobody in once core is stopping', async () => {
    const { token } = person();
    let answered: (session: OfficeSession | null) => void = () => undefined;
    let asked = false;
    const { slow } = await patient(() => {
      asked = true;
      return new Promise((resolve) => (answered = resolve));
    });
    const late = open(address(token));
    await expect.poll(() => asked).toBe(true);
    const stopped = slow.close();
    await pause(20);
    answered(tokens.get(token) ?? null);
    expect((await late).status).toBe(503);
    await stopped;
    expect(received).toEqual([]);
  });

  it('frees a refused connection that the other side never closes', async () => {
    const socket = connect({ host: '127.0.0.1', port, allowHalfOpen: true });
    socket.on('error', () => undefined);
    socket.write(
      'GET /cool/ws?x=1 HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
    );
    let bytes = '';
    socket.on('data', (chunk: Buffer) => (bytes += chunk.toString()));
    await expect.poll(() => bytes).toContain('403');
    const held = () =>
      new Promise<number>((resolve) => {
        app.server.getConnections((_, count) => {
          resolve(count);
        });
      });
    await expect.poll(held).toBe(0);
    socket.destroy();
  });

  it('cuts who lost the right while the editor was answering', async () => {
    answer = 'silent';
    const carol = person();
    const pending = open(address(carol.token));
    await expect.poll(() => received.length).toBe(1);
    withdrawn.add(carol.userId);
    await expect(pending).rejects.toThrow();
  });

  it('keeps the connection when the right cannot be read', async () => {
    const { token } = person();
    const alice = await open(address(token));
    broken = true;
    await pause(200);
    alice.socket.write(typed('ici'));
    await expect.poll(() => sent[0]).toEqual(typed('ici'));
  });

  const { token: good } = person();
  const { token: second } = person(false);
  it.each([
    ['no token', `/cool/ws?${src()}`],
    ['an unknown token', address(`${TENANT}.inconnu`)],
    ['two tokens', `${address(good)}&access_token=${second}`],
    ['a second token in another case', `${address(good)}&Access_Token=${second}`],
    ['a second token, its name encoded', `${address(good)}&access%5Ftoken=${second}`],
    ['two files', `${address(good)}&${src(newId())}`],
    ['another file', address(good).replace(NODE, newId())],
    ['another host', address(good).replace('core.test', 'ailleurs.test')],
    ['a token after a semicolon', `${address(good)};access_token=${second}`],
    ['a token after a second question mark', `${address(good)}?access_token=${second}`],
    ['a request header chosen by the page', `${address(good)}&access_header=X-A%3A%20b`],
    ['a fragment', `${address(good)}#x`],
  ])('refuses %s, without asking the editor', async (_, path) => {
    expect((await open(path)).status).toBe(403);
    expect(received).toEqual([]);
  });

  it('refuses a body', async () => {
    const { token } = person();
    expect((await open(address(token), { 'content-length': '3' })).status).toBe(403);
    expect(received).toEqual([]);
  });

  it('answers when the editor refuses, is silent or is down, and never logs the token', async () => {
    const { token } = person();
    answer = 'refuse';
    expect((await open(address(token))).status).toBe(502);
    answer = 'silent';
    expect((await open(address(token))).status).toBe(502);
    for (const socket of opened) socket.destroy();
    await new Promise((resolve) => editor.close(resolve));
    expect((await open(address(token))).status).toBe(502);
    expect(logs).not.toContain(token);
  });

  it('leaves the other requests alone, even those that ask for another protocol', async () => {
    const other = await open('/autre', { upgrade: 'h2c' });
    expect(other.status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${String(port)}/cool/ws`)).status).toBe(404);
  });

  it('closes everything when core stops', async () => {
    const { token } = person();
    const alice = await open(address(token));
    await app.close();
    await alice.ended;
    await expect.poll(() => opened[0]?.readableEnded).toBe(true);
  });
});
