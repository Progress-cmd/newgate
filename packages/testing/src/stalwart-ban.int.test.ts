import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStalwartTestServer, type StalwartTestServer } from './stalwart.ts';
import { createTestIssuer, type TestIssuer } from './stalwart-issuer.ts';

/*
 * T9 de docs/securite/agenda-contacts.md (D-63, D-118) : une rafale d'échecs ferme la porte à
 * l'adresse qui les fait, à elle seule, et pour un temps. Par défaut, Stalwart bannit sans fin.
 * Les adresses arrivent par X-Forwarded-For, comme derrière Traefik.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CORE_SUBNET = '10.77.0.0/24';
const CORE = '10.77.0.5';

const line = (value: object) => JSON.stringify(value);
const allowCore = line({
  '@type': 'upsert',
  object: 'AllowedIp',
  matchOn: ['address'],
  value: { core: { address: CORE_SUBNET, reason: 'core de test' } },
});

let issuer: TestIssuer;
/** Le plan tel quel. */
let planned: StalwartTestServer;
/** Le même, avec un bannissement assez court pour en voir la fin. */
let short: StalwartTestServer;
let token: string;

beforeAll(async () => {
  issuer = await createTestIssuer();
  token = await issuer.sign({
    sub: randomUUID(),
    aud: 'newgate-stalwart',
    scope: 'urn:ietf:params:oauth:scope:calendars',
    client_id: 'newgate-core',
  });
  [planned, short] = await Promise.all([
    startStalwartTestServer({ issuer, extraPlan: allowCore }),
    startStalwartTestServer({
      issuer,
      extraPlan: line({
        '@type': 'update',
        object: 'Security',
        value: { authBanRate: { count: 5, period: HOUR }, authBanPeriod: 5_000 },
      }),
    }),
  ]);
});

afterAll(async () => {
  await Promise.all([planned.stop(), short.stop()]);
  await issuer.stop();
});

async function status(server: StalwartTestServer, ip: string | null, authorization: string) {
  const response = await fetch(`${server.baseUrl}/dav/cal/`, {
    method: 'PROPFIND',
    headers: { authorization, depth: '0', ...(ip === null ? {} : { 'x-forwarded-for': ip }) },
  });
  await response.body?.cancel();
  return response.status;
}

const wrong = () => `Basic ${btoa(`${randomUUID()}@dav.test:${randomUUID()}`)}`;
const good = (server: StalwartTestServer, ip: string | null) =>
  status(server, ip, `Bearer ${token}`);

/** `count` mots de passe faux, dix à la fois. */
async function guess(server: StalwartTestServer, ip: string, count: number) {
  for (let done = 0; done < count; done += 10) {
    await Promise.all(
      Array.from({ length: Math.min(10, count - done) }, () => status(server, ip, wrong())),
    );
  }
}

describe('bannissement (D-118)', () => {
  it('shuts out the guessing address alone, never core nor the others', async () => {
    const [guesser, neighbour] = ['198.51.100.7', '198.51.100.8'];
    // Un appareil oublié, au mot de passe révoqué, ne ferme pas la porte aux autres de la maison.
    await guess(planned, guesser, 60);
    expect(await good(planned, guesser)).toBe(207);

    await guess(planned, guesser, 60);
    expect(await good(planned, guesser)).toBe(403);
    expect(await good(planned, neighbour)).toBe(207);
    expect(await good(planned, null)).toBe(207);

    await guess(planned, CORE, 150);
    expect(await good(planned, CORE)).toBe(207);
  });

  it('lets the address back in once the time is over', async () => {
    const ip = '198.51.100.9';
    await guess(short, ip, 10);
    expect(await good(short, ip)).toBe(403);
    await expect.poll(() => good(short, ip), { timeout: 20_000, interval: 500 }).toBe(207);
  });

  it('gives every ban an end', async () => {
    const [settings, bans] = await planned.withRecovery(async (admin) => {
      const read = async (object: string, ids: string[] | null) => {
        const [response] = await admin.jmap(
          ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'],
          [[`x:${object}/get`, { accountId: admin.accountId, ids }, 'g']],
        );
        return response?.[1].list as Record<string, unknown>[];
      };
      return [await read('Security', ['singleton']), await read('BlockedIp', null)];
    });
    expect(settings[0]).toMatchObject({
      authBanRate: { count: 100, period: HOUR },
      authBanPeriod: HOUR,
      abuseBanPeriod: DAY,
      loiterBanPeriod: DAY,
      scanBanPeriod: DAY,
    });
    expect(bans).toHaveLength(1);
    expect(bans[0]?.expiresAt).toEqual(expect.any(String));
  });
});
