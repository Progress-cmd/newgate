// Une réponse envoyée avant la fin du corps (refus 401, 429, 503…) ferme la connexion : sinon Node
// continue de lire le corps annoncé, sans limite de durée, hors de tout sémaphore (D-51).
import { connect, type Socket } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { closeUnreadRequests } from './connection.ts';

let app: FastifyInstance | undefined;
let socket: Socket | undefined;

afterEach(async () => {
  socket?.destroy();
  await app?.close();
  app = undefined;
});

async function serve(): Promise<number> {
  app = Fastify();
  closeUnreadRequests(app);
  app.addHook('onRequest', async (request, reply) => {
    if (request.method === 'PUT') return reply.code(401).send({ refused: true });
  });
  app.put('/x', () => ({ ok: true }));
  app.get('/x', () => ({ ok: true }));
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  if (address === null || typeof address === 'string') throw new Error('pas de port');
  return address.port;
}

/** Envoie `raw`, rend ce que le serveur répond et si la connexion a été fermée dans le délai. */
function exchange(port: number, raw: string, waitMs: number) {
  return new Promise<{ text: string; closed: boolean }>((resolve) => {
    let text = '';
    socket = connect(port, '127.0.0.1', () => socket?.write(raw));
    socket.on('data', (chunk) => (text += chunk.toString()));
    const timer = setTimeout(() => {
      resolve({ text, closed: false });
    }, waitMs);
    socket.on('close', () => {
      clearTimeout(timer);
      resolve({ text, closed: true });
    });
  });
}

describe('closeUnreadRequests', () => {
  it('closes the connection after refusing a request whose body is still coming', async () => {
    const port = await serve();
    const { text, closed } = await exchange(
      port,
      'PUT /x HTTP/1.1\r\nhost: a\r\ncontent-type: application/octet-stream\r\n' +
        'content-length: 1000000\r\n\r\nabc',
      3000,
    );
    expect(text).toMatch(/^HTTP\/1\.1 401/);
    expect(text.toLowerCase()).toContain('connection: close');
    expect(closed).toBe(true);
  });

  it('keeps the connection alive when the request is complete', async () => {
    const port = await serve();
    const { text, closed } = await exchange(port, 'GET /x HTTP/1.1\r\nhost: a\r\n\r\n', 300);
    expect(text).toMatch(/^HTTP\/1\.1 200/);
    expect(text.toLowerCase()).toContain('connection: keep-alive');
    expect(closed).toBe(false);
  });
});
