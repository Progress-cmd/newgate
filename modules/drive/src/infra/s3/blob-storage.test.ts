// Client S3 dimensionné pour le sémaphore des transferts, avec des délais (D-51) : sans eux, un S3
// muet bloquerait un transfert, et sa place, indéfiniment.
import { describe, expect, it } from 'vitest';
import { DEFAULT_DRIVE_LIMITS } from '../../http/routes.ts';
import { s3RequestHandlerOptions } from './blob-storage.ts';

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
  });

  it('follows a configured socket count', () => {
    expect(s3RequestHandlerOptions({ maxSockets: 40 }).httpAgent.maxSockets).toBe(40);
  });
});
