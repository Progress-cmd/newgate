import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, importJWK, type JWK, SignJWT, type JWTPayload } from 'jose';

/**
 * Émetteur OIDC minimal pour les tests : il joue le rôle que `core` tiendra pour Stalwart (D-61),
 * c'est-à-dire servir la découverte et le JWKS, et signer des jetons d'accès ES256.
 */
export interface TestIssuer {
  /** URL de l'émetteur, sans barre finale (`http://127.0.0.1:<port>`). */
  url: string;
  /** Signe un jeton d'accès ; `iss`, `iat`, `exp` (60 s) et `jti` sont fournis s'ils manquent. */
  sign(claims: JWTPayload): Promise<string>;
  stop(): Promise<void>;
}

export async function createTestIssuer(
  opts: {
    host?: string;
    port?: number;
    /** Clé privée ES256 d'un autre signataire (le module mail) : l'émetteur publie sa partie publique. */
    privateKey?: JWK;
  } = {},
): Promise<TestIssuer> {
  type PrivateKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
  let privateKey: PrivateKey;
  let KID: string;
  let publicJwk: JWK;
  if (opts.privateKey === undefined) {
    const pair = await generateKeyPair('ES256');
    privateKey = pair.privateKey;
    // Un kid par instance : un émetteur redémarré a une nouvelle clé (fait 9).
    KID = `test-${randomUUID()}`;
    publicJwk = await exportJWK(pair.publicKey);
  } else {
    const { kid } = opts.privateKey;
    // Partie publique seulement : jamais `d`.
    const publicPart: JWK = Object.fromEntries(
      Object.entries(opts.privateKey).filter(([key]) => ['kty', 'crv', 'x', 'y'].includes(key)),
    );
    privateKey = (await importJWK(opts.privateKey, 'ES256')) as PrivateKey;
    KID = kid ?? `test-${randomUUID()}`;
    publicJwk = publicPart;
  }
  const jwk = { ...publicJwk, kid: KID, alg: 'ES256', use: 'sig' };
  const host = opts.host ?? '127.0.0.1';
  let url = '';

  const server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/.well-known/openid-configuration') {
      send(200, {
        issuer: url,
        jwks_uri: `${url}/jwks.json`,
        // Stalwart lit la découverte : ces champs n'ont aucun effet, mais un émetteur réel les publie.
        authorization_endpoint: `${url}/authorize`,
        token_endpoint: `${url}/token`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['ES256'],
      });
    } else if (req.method === 'GET' && req.url === '/jwks.json') {
      send(200, { keys: [jwk] });
    } else {
      send(404, { error: 'not_found' });
    }
  });
  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, host, resolve));
  const { port } = server.address() as AddressInfo;
  url = `http://${host}:${String(port)}`;

  return {
    url,
    async sign(claims) {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({ iss: url, iat: now, exp: now + 60, jti: randomUUID(), ...claims })
        .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: KID })
        .sign(privateKey);
    },
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}
