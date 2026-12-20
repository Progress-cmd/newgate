import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { connectEditor } from './editor-client.ts';

const servers: { close(): void }[] = [];
const sockets: { destroy(): void }[] = [];
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const server of servers.splice(0)) server.close();
});

const listen = async (server: Server | ReturnType<typeof createTcpServer>): Promise<string> => {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('adresse inconnue');
  return `http://127.0.0.1:${String(address.port)}`;
};

/** Trame texte non masquée, de moins de 126 octets. */
const frame = (text: string) => {
  const payload = Buffer.from(text);
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
};

/** Éditeur factice : accepte la WebSocket et envoie `messages`, puis plus rien. */
async function fakeEditor(messages: string[]): Promise<string> {
  const server = createServer();
  server.on('upgrade', (request, socket) => {
    sockets.push(socket);
    const accept = createHash('sha1')
      .update(`${String(request.headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    for (const message of messages) socket.write(frame(message));
    socket.on('data', () => undefined);
  });
  return listen(server);
}

const session = (url: string) => ({ url, wopiSrc: 'http://core.test/wopi/files/1', token: 't' });

describe('connectEditor', () => {
  it('gives up when the WebSocket never opens', async () => {
    // Accepte la connexion TCP, ne répond jamais.
    const server = createTcpServer((socket) => sockets.push(socket));
    const url = await listen(server);
    const started = Date.now();
    await expect(connectEditor({ ...session(url), openTimeoutMs: 300 })).rejects.toThrow(
      /WebSocket de l'éditeur.*délai/,
    );
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('names the last messages by their prefix only: the rest may be the text of the document', async () => {
    const url = await fakeEditor([
      'textselectioncontent: Texte secret du document',
      'status: secret aussi',
    ]);
    const client = await connectEditor(session(url));
    const error = await client.waitFor('jamais:', 500).catch((cause: unknown) => cause);
    client.close();
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('textselectioncontent: | status:');
    expect((error as Error).message).not.toMatch(/secret/);
  });
});
