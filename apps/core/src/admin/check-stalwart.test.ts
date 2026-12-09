// admin check-stalwart (D-69) : après chaque déploiement, Stalwart accepte un jeton dérivé.
import { generateKeyPairSync, verify } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { runAdmin } from './cli.ts';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwk = { ...privateKey.export({ format: 'jwk' }), kid: 'probe-test', alg: 'ES256' };

/** Faux Stalwart : session JMAP seulement pour un jeton ES256 valide de la bonne audience. */
function fakeStalwart(accept: boolean): Promise<{ server: Server; url: string; seen: string[] }> {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const [header = '', payload = '', signature = ''] = token.split('.');
    const valid = verify(
      'sha256',
      Buffer.from(`${header}.${payload}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url'),
    );
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString() || '{}') as {
      sub?: string;
      aud?: string | string[];
    };
    seen.push(`${req.url ?? ''} ${claims.sub ?? ''}`);
    if (!accept || !valid || req.url !== '/jmap/session') {
      res.writeHead(401).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ capabilities: { 'urn:ietf:params:jmap:calendars': {} } }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${String(port)}`, seen });
    });
  });
}

const env = (url: string) => ({
  NEWGATE_STALWART_JMAP_URL: url,
  NEWGATE_STALWART_ISSUER: 'http://newgate-stalwart-issuer:8080',
  NEWGATE_STALWART_TOKEN_KEY: JSON.stringify(jwk),
  NEWGATE_STALWART_ACCOUNT_DOMAIN: 'dav.example.org',
  NEWGATE_DAV_URL: 'https://dav.example.org',
});

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) }, out, err };
}

let running: Server | undefined;
afterEach(() => {
  running?.close();
  running = undefined;
});

describe('admin check-stalwart', () => {
  it('answers 0 when Stalwart opens a JMAP session for a derived token of the probe account', async () => {
    const stalwart = await fakeStalwart(true);
    running = stalwart.server;
    const { io, out } = capture();
    expect(await runAdmin(['check-stalwart'], env(stalwart.url), io)).toBe(0);
    expect(out.join('\n')).toContain('Stalwart accepte un jeton dérivé');
    // Un compte de sonde fixe, jamais celui d'un utilisateur.
    expect(stalwart.seen).toEqual([
      '/jmap/session 00000000-0000-0000-0000-000000000000@dav.example.org',
    ]);
  });

  it('answers 1 without quoting the key when Stalwart refuses the token', async () => {
    const stalwart = await fakeStalwart(false);
    running = stalwart.server;
    const { io, out, err } = capture();
    expect(await runAdmin(['check-stalwart'], env(stalwart.url), io)).toBe(1);
    expect(err.join('\n')).toContain('Stalwart refuse le jeton dérivé (HTTP 401)');
    expect(out.join('\n') + err.join('\n')).not.toContain(String(jwk.d));
  });
});
