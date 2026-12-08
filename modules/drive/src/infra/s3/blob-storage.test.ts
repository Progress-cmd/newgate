// Client S3 dimensionné pour le sémaphore des transferts, avec des délais (D-51) : sans eux, un S3
// muet bloquerait un transfert, et sa place, indéfiniment.
import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_DRIVE_LIMITS } from '../../http/routes.ts';
import { createS3BlobStorage, s3RequestHandlerOptions } from './blob-storage.ts';

/** Faux S3 qui accepte les connexions et se tait (volume bloqué, disque plein). */
async function silentS3(
  onRequest: (socket: Socket) => void = () => undefined,
): Promise<{ endpoint: string; server: Server; stop: () => Promise<void> }> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('data', () => {
      onRequest(socket);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no address');
  return {
    endpoint: `http://127.0.0.1:${String(address.port)}`,
    server,
    stop: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

describe('S3 client connections', () => {
  it('opens enough sockets for every transfer slot with its parallel parts', () => {
    const options = s3RequestHandlerOptions({});
    expect(options.httpAgent.maxSockets).toBeGreaterThanOrEqual(
      DEFAULT_DRIVE_LIMITS.transfersGlobal * 4,
    );
    expect(options.httpsAgent.maxSockets).toBe(options.httpAgent.maxSockets);
  });

  it('gives up on a silent S3: connection and idle timeouts are set', () => {
    const options = s3RequestHandlerOptions({});
    expect(options.connectionTimeout).toBe(5_000);
    // Plus long que la fenêtre du débit minimal : c'est elle qui coupe un client lent, pas S3.
    expect(options.requestTimeout).toBeGreaterThan(DEFAULT_DRIVE_LIMITS.minimumRate.windowMs);
    expect(options.socketTimeout).toBe(options.requestTimeout);
    expect(options.throwOnRequestTimeout).toBe(true);
  });

  it('follows a configured socket count', () => {
    expect(s3RequestHandlerOptions({ maxSockets: 40 }).httpAgent.maxSockets).toBe(40);
  });
});

describe('S3 client against a silent server', () => {
  let stop: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await stop?.();
    stop = undefined;
  });

  function storage(endpoint: string) {
    return createS3BlobStorage({
      endpoint,
      region: 'us-east-1',
      bucket: 'newgate',
      accessKeyId: 'test',
      secretAccessKey: 'test',
      idleTimeoutMs: 300,
    });
  }

  it('fails a request whose response never starts', async () => {
    const s3 = await silentS3();
    stop = s3.stop;
    const store = storage(s3.endpoint);
    const started = Date.now();
    await expect(store.ping()).rejects.toThrow(/timed out|timeout|exceeded/i);
    expect(Date.now() - started).toBeLessThan(5_000);
    store.close();
  });

  it('fails a download whose body stops flowing', async () => {
    const s3 = await silentS3((socket) => {
      socket.write(
        'HTTP/1.1 200 OK\r\nContent-Length: 1000\r\nContent-Type: application/octet-stream\r\n\r\n' +
          'x'.repeat(10),
      );
    });
    stop = s3.stop;
    const store = storage(s3.endpoint);
    const { body } = await store.get('t/x/drive/y');
    const read = (async () => {
      for await (const chunk of body) void chunk;
    })();
    await expect(read).rejects.toThrow();
    store.close();
  });
});
