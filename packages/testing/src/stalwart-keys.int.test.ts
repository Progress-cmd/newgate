import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { startStalwartTestServer, type StalwartTestServer } from './stalwart.ts';
import { createTestIssuer, type TestIssuer } from './stalwart-issuer.ts';

/*
 * Faits 9 à 11 de la version épinglée (D-63, D-69) : comment Stalwart traite l'émetteur des jetons
 * dérivés et l'adresse du client. Ils fondent la clé persistante à kid stable, l'émetteur statique
 * toujours disponible, la rotation par redémarrage et l'en-tête posé par le proxy de dev.
 */

const CALENDARS = 'urn:ietf:params:oauth:scope:calendars';

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === 'object') resolve(address.port);
        else reject(new Error('no port'));
      });
    });
  });
}

const tokenFrom = (issuer: TestIssuer, sub: string) =>
  issuer.sign({ sub, aud: 'newgate-stalwart', scope: CALENDARS, client_id: 'newgate-core' });

async function sessionStatus(baseUrl: string, token: string, headers: Record<string, string> = {}) {
  const response = await fetch(`${baseUrl}/jmap/session`, {
    headers: { authorization: `Bearer ${token}`, ...headers },
  });
  await response.body?.cancel();
  return response.status;
}

/**
 * Attend la mise à jour des règles antispam qui suit le démarrage : elle reconstruit toute la
 * configuration, donc relit l'émetteur une fois. Les faits ci-dessous valent après elle.
 */
async function rulesUpdated(server: StalwartTestServer): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (!server.logs().includes('spam.rules-updated')) {
    if (Date.now() > deadline) throw new Error('règles antispam jamais mises à jour');
    await sleep(250);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('fait 9 : une nouvelle clé de l’émetteur n’est lue qu’au redémarrage (D-69)', () => {
  it('rejects a token signed with a new kid until Stalwart restarts', async () => {
    const port = await freePort();
    let issuer = await createTestIssuer({ port });
    const server = await startStalwartTestServer({ issuer });
    try {
      await rulesUpdated(server);
      const sub = randomUUID();
      expect(await sessionStatus(server.baseUrl, await tokenFrom(issuer, sub))).toBe(200);

      // Rotation : même URL, nouvelle clé, nouveau kid.
      await issuer.stop();
      issuer = await createTestIssuer({ port });
      const rotated = await tokenFrom(issuer, sub);
      expect(await sessionStatus(server.baseUrl, rotated)).toBe(401);
      await sleep(10_000);
      expect(await sessionStatus(server.baseUrl, rotated)).toBe(401);

      await server.restart();
      expect(await sessionStatus(server.baseUrl, await tokenFrom(issuer, sub))).toBe(200);
    } finally {
      await server.stop();
      await issuer.stop();
    }
  });
});

describe('fait 10 : l’émetteur doit répondre au démarrage de Stalwart (D-69)', () => {
  it('stays broken when the issuer comes up after Stalwart, until Stalwart restarts', async () => {
    const port = await freePort();
    // Personne n'écoute encore sur ce port quand Stalwart démarre.
    const server = await startStalwartTestServer({
      issuer: { url: `http://127.0.0.1:${String(port)}` },
    });
    await rulesUpdated(server);
    const issuer = await createTestIssuer({ port });
    try {
      const sub = randomUUID();
      await sleep(10_000);
      expect(await sessionStatus(server.baseUrl, await tokenFrom(issuer, sub))).not.toBe(200);

      await server.restart();
      expect(await sessionStatus(server.baseUrl, await tokenFrom(issuer, sub))).toBe(200);
    } finally {
      await server.stop();
      await issuer.stop();
    }
  });
});

describe('fait 11 : adresse du client lue dans X-Forwarded-For (D-63)', () => {
  it('takes the client address from the header and refuses a forwarded loopback address', async () => {
    const issuer = await createTestIssuer();
    const server = await startStalwartTestServer({ issuer });
    try {
      const token = await tokenFrom(issuer, randomUUID());
      // Sans en-tête (core en direct) : l'adresse du pair, 127.0.0.1.
      expect(await sessionStatus(server.baseUrl, token)).toBe(200);
      expect(await sessionStatus(server.baseUrl, token, { 'x-forwarded-for': '192.0.2.10' })).toBe(
        200,
      );
      // Une boucle locale venue de l'en-tête est refusée : le proxy de dev pose 192.0.2.10.
      expect(await sessionStatus(server.baseUrl, token, { 'x-forwarded-for': '127.0.0.1' })).toBe(
        400,
      );
    } finally {
      await server.stop();
      await issuer.stop();
    }
  });
});
