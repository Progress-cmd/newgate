import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createClamdScanner } from './clamd.ts';

interface Seen {
  command: string;
  frames: number[];
  terminated: boolean;
  bytes: number;
}

/** Faux `clamd` : lit les trames INSTREAM, puis répond comme le test le demande. */
async function fakeClamd(
  behavior: (seen: Seen, socket: Socket) => void,
  opts: { replyBeforeEnd?: string; command?: string } = {},
): Promise<{ url: string; seen: Seen[]; close(): Promise<void> }> {
  const seen: Seen[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    const state: Seen = { command: '', frames: [], terminated: false, bytes: 0 };
    seen.push(state);
    let buffer = Buffer.alloc(0);
    let inStream = false;
    if (opts.replyBeforeEnd !== undefined) socket.write(opts.replyBeforeEnd);
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!inStream) {
        const nl = buffer.indexOf('\n');
        if (nl === -1) return;
        state.command = buffer.subarray(0, nl + 1).toString('latin1');
        buffer = buffer.subarray(nl + 1);
        if (state.command !== 'nINSTREAM\n') {
          behavior(state, socket);
          return;
        }
        inStream = true;
      }
      while (buffer.length >= 4) {
        const length = buffer.readUInt32BE(0);
        if (length === 0) {
          state.terminated = true;
          buffer = buffer.subarray(4);
          behavior(state, socket);
          return;
        }
        if (buffer.length < 4 + length) return;
        state.frames.push(length);
        state.bytes += length;
        buffer = buffer.subarray(4 + length);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('port attendu');
  return {
    url: `tcp://127.0.0.1:${String(address.port)}`,
    seen,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

const streamOf = (...parts: Uint8Array[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
const noAbort = (): AbortSignal => new AbortController().signal;

let closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers) await close();
  closers = [];
});
async function start(
  ...args: Parameters<typeof fakeClamd>
): Promise<Awaited<ReturnType<typeof fakeClamd>>> {
  const server = await fakeClamd(...args);
  closers.push(() => server.close());
  return server;
}

describe('createClamdScanner : INSTREAM', () => {
  it('découpe le flux en trames (longueur sur 4 octets gros-boutiste, fin à zéro) et lit OK', async () => {
    const server = await start((_seen, socket) => socket.end('stream: OK\n'));
    const scanner = createClamdScanner({ url: server.url });
    const data = new Uint8Array(200_000).fill(7);
    const result = await scanner.scan(
      streamOf(data.subarray(0, 70_000), data.subarray(70_000)),
      data.length,
      noAbort(),
    );
    expect(result).toEqual({ kind: 'ok' });
    const [seen] = server.seen;
    expect(seen?.command).toBe('nINSTREAM\n');
    expect(seen?.terminated).toBe(true);
    expect(seen?.bytes).toBe(200_000);
    expect(Math.max(...(seen?.frames ?? []))).toBeLessThanOrEqual(65_536);
  });

  it('un flux vide envoie seulement la fin', async () => {
    const server = await start((_seen, socket) => socket.end('stream: OK\n'));
    const result = await createClamdScanner({ url: server.url }).scan(streamOf(), 0, noAbort());
    expect(result).toEqual({ kind: 'ok' });
    expect(server.seen[0]?.frames).toEqual([]);
    expect(server.seen[0]?.terminated).toBe(true);
  });

  it('lit FOUND et le nom de la signature', async () => {
    const server = await start((_s, socket) => socket.end('stream: NewGate.Test.EICAR FOUND\n'));
    const result = await createClamdScanner({ url: server.url }).scan(
      streamOf(Uint8Array.of(1, 2, 3)),
      3,
      noAbort(),
    );
    expect(result).toEqual({ kind: 'found', signature: 'NewGate.Test.EICAR' });
  });

  it('accepte le suffixe .UNOFFICIAL et ignore les zéros de fin', async () => {
    const server = await start((_s, socket) =>
      socket.end('stream: NewGate.Test.Marker.UNOFFICIAL FOUND\0'),
    );
    const result = await createClamdScanner({ url: server.url }).scan(
      streamOf(Uint8Array.of(1)),
      1,
      noAbort(),
    );
    expect(result).toEqual({ kind: 'found', signature: 'NewGate.Test.Marker.UNOFFICIAL' });
  });

  it.each([
    'stream: Evil name;rm -rf FOUND\n',
    `stream: ${'A'.repeat(129)} FOUND\n`,
    'stream: é FOUND\n',
    'stream:  FOUND\n',
  ])('une signature hors de [A-Za-z0-9._:-]{1,128} devient unknown (%#)', async (reply) => {
    const server = await start((_s, socket) => socket.end(reply));
    const result = await createClamdScanner({ url: server.url }).scan(
      streamOf(Uint8Array.of(1)),
      1,
      noAbort(),
    );
    expect(result).toEqual({ kind: 'found', signature: 'unknown' });
  });

  it.each([
    'INSTREAM size limit exceeded. ERROR\n',
    'stream: Can not open file ERROR\n',
    'COMMAND READ TIMED OUT\n',
    'quelque chose\n',
    'stream: OKAY\n',
    '\n',
  ])('toute autre réponse est une erreur, jamais un verdict (%#)', async (reply) => {
    const server = await start((_s, socket) => socket.end(reply));
    const result = await createClamdScanner({ url: server.url }).scan(
      streamOf(Uint8Array.of(1)),
      1,
      noAbort(),
    );
    expect(result.kind).toBe('error');
  });

  it('classe ERROR en engine', async () => {
    const server = await start((_s, socket) => socket.end('INSTREAM size limit exceeded. ERROR\n'));
    const result = await createClamdScanner({ url: server.url }).scan(
      streamOf(Uint8Array.of(1)),
      1,
      noAbort(),
    );
    expect(result).toEqual({ kind: 'error', code: 'engine' });
  });

  it('une réponse de plus de 1 Kio est une erreur', async () => {
    const server = await start((_s, socket) => socket.end(`stream: ${'A'.repeat(2000)} FOUND\n`));
    const result = await createClamdScanner({ url: server.url }).scan(
      streamOf(Uint8Array.of(1)),
      1,
      noAbort(),
    );
    expect(result).toEqual({ kind: 'error', code: 'reply-too-long' });
  });

  it('un OK reçu avant la fin du flux n’est jamais pris pour un verdict', async () => {
    const server = await start(() => undefined, { replyBeforeEnd: 'stream: OK\n' });
    const slow = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(Uint8Array.of(1));
        await new Promise((r) => setTimeout(r, 100));
        controller.enqueue(Uint8Array.of(2));
        controller.close();
      },
    });
    const result = await createClamdScanner({ url: server.url }).scan(slow, 2, noAbort());
    expect(result.kind).toBe('error');
  });

  it('connexion refusée : erreur unreachable', async () => {
    const server = await start(() => undefined);
    await server.close();
    closers = [];
    const result = await createClamdScanner({ url: server.url }).scan(
      streamOf(Uint8Array.of(1)),
      1,
      noAbort(),
    );
    expect(result).toEqual({ kind: 'error', code: 'unreachable' });
  });

  it('serveur muet : délai, jamais de verdict', async () => {
    const server = await start(() => undefined);
    const started = Date.now();
    const result = await createClamdScanner({ url: server.url, replyTimeoutMs: 150 }).scan(
      streamOf(Uint8Array.of(1)),
      1,
      noAbort(),
    );
    expect(result).toEqual({ kind: 'error', code: 'timeout' });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('source muette : délai d’inactivité', async () => {
    const server = await start((_s, socket) => socket.end('stream: OK\n'));
    const stalled = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => undefined) });
    const result = await createClamdScanner({ url: server.url, idleTimeoutMs: 150 }).scan(
      stalled,
      10,
      noAbort(),
    );
    expect(result).toEqual({ kind: 'error', code: 'timeout' });
    expect(server.seen[0]?.terminated).toBe(false);
  });

  it('annulation par le signal, pendant l’attente de la réponse', async () => {
    const server = await start(() => undefined);
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, 100);
    const result = await createClamdScanner({ url: server.url }).scan(
      streamOf(Uint8Array.of(1)),
      1,
      controller.signal,
    );
    expect(result).toEqual({ kind: 'error', code: 'aborted' });
  });

  it('signal déjà levé : aucune connexion', async () => {
    const server = await start(() => undefined);
    const controller = new AbortController();
    controller.abort();
    const result = await createClamdScanner({ url: server.url }).scan(
      streamOf(Uint8Array.of(1)),
      1,
      controller.signal,
    );
    expect(result).toEqual({ kind: 'error', code: 'aborted' });
    expect(server.seen).toHaveLength(0);
  });

  it('flux source en erreur : la fin INSTREAM n’est jamais envoyée', async () => {
    const server = await start((_s, socket) => socket.end('stream: OK\n'));
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.of(1, 2, 3));
        controller.error(new Error('S3 coupé'));
      },
    });
    const result = await createClamdScanner({ url: server.url }).scan(broken, 3, noAbort());
    expect(result).toEqual({ kind: 'error', code: 'source' });
    await new Promise((r) => setTimeout(r, 100));
    expect(server.seen[0]?.terminated).toBe(false);
  });

  it.each([
    ['plus court que la taille annoncée', 5, 3],
    ['plus long que la taille annoncée', 3, 5],
  ])('flux %s : erreur, fin jamais envoyée', async (_name, declared, actual) => {
    const server = await start((_s, socket) => socket.end('stream: OK\n'));
    const result = await createClamdScanner({ url: server.url }).scan(
      streamOf(new Uint8Array(actual)),
      declared,
      noAbort(),
    );
    expect(result).toEqual({ kind: 'error', code: 'size-mismatch' });
    await new Promise((r) => setTimeout(r, 100));
    expect(server.seen[0]?.terminated).toBe(false);
  });

  it('serveur qui coupe sans répondre : erreur', async () => {
    const server = await start((_s, socket) => socket.destroy());
    const result = await createClamdScanner({ url: server.url }).scan(
      streamOf(Uint8Array.of(1)),
      1,
      noAbort(),
    );
    expect(result.kind).toBe('error');
  });
});

describe('createClamdScanner : version et adresse', () => {
  it('lit la version de clamd', async () => {
    const server = await start((_s, socket) =>
      socket.end('ClamAV 1.4.7/28218/Mon Dec 21 06:25:33 2026\n'),
    );
    expect(await createClamdScanner({ url: server.url }).version()).toBe(
      'ClamAV 1.4.7/28218/Mon Dec 21 06:25:33 2026',
    );
    expect(server.seen[0]?.command).toBe('nVERSION\n');
  });

  it('sans base de signatures officielle (signatures de test), clamd ne donne que sa version', async () => {
    const server = await start((_s, socket) => socket.end('ClamAV 1.4.7\n'));
    expect(await createClamdScanner({ url: server.url }).version()).toBe('ClamAV 1.4.7');
  });

  it('une version au format inattendu est notée unknown', async () => {
    const server = await start((_s, socket) => socket.end('n’importe quoi; drop table\n'));
    expect(await createClamdScanner({ url: server.url }).version()).toBe('unknown');
  });

  it('version : clamd injoignable, l’appel échoue', async () => {
    const server = await start(() => undefined);
    await server.close();
    closers = [];
    await expect(createClamdScanner({ url: server.url }).version()).rejects.toThrow();
  });

  it.each(['http://clamd:3310', 'clamd:3310', 'tcp://clamd', 'tcp://:3310', ''])(
    'refuse l’adresse %s',
    (url) => {
      expect(() => createClamdScanner({ url })).toThrow();
    },
  );
});
