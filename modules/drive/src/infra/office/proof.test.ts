import { createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createOfficeDiscovery } from './discovery.ts';
import { verifyProof, type ProofKeys } from './proof.ts';

// Écart entre l'an 1 et 1970 en tics de 100 ns (horodatage .NET de WOPI).
const EPOCH_TICKS = 621_355_968_000_000_000n;
const NOW = new Date('2026-12-13T10:00:00.000Z');

function ticks(date: Date): bigint {
  return BigInt(date.getTime()) * 10_000n + EPOCH_TICKS;
}

/** Message signé par Collabora : longueur sur 4 octets gros-boutiste, puis valeur, trois fois. */
function message(token: string, url: string, timestamp: bigint): Buffer {
  const t = Buffer.from(token, 'utf8');
  const u = Buffer.from(url.toUpperCase(), 'utf8');
  const head = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  const ts = Buffer.alloc(8);
  ts.writeBigInt64BE(timestamp);
  return Buffer.concat([head(t.length), t, head(u.length), u, head(8), ts]);
}

function newKey() {
  return generateKeyPairSync('rsa', { modulusLength: 2048 });
}

function signWith(privateKey: KeyObject, token: string, url: string, timestamp: bigint): string {
  return sign('sha256', message(token, url, timestamp), privateKey).toString('base64');
}

const TOKEN = 'dev-jeton-factice';
const URL_ = 'https://core.example.org/wopi/files/0191f3a0?access_token=dev-jeton-factice';

describe('verifyProof', () => {
  const current = newKey();
  const old = newKey();
  const keys: ProofKeys = { current: current.publicKey, old: old.publicKey };
  const ts = ticks(NOW);

  function input(overrides: Partial<Parameters<typeof verifyProof>[1]> = {}) {
    return {
      accessToken: TOKEN,
      url: URL_,
      timestamp: ts.toString(),
      proof: signWith(current.privateKey, TOKEN, URL_, ts),
      proofOld: signWith(old.privateKey, TOKEN, URL_, ts),
      now: NOW,
      ...overrides,
    };
  }

  it('accepte une signature valable', () => {
    expect(verifyProof(keys, input())).toBe(true);
  });

  it("met l'URL en majuscules avant de la comparer à la signature", () => {
    expect(verifyProof(keys, input({ url: URL_.toLowerCase() }))).toBe(true);
  });

  it('refuse un octet changé dans le jeton', () => {
    expect(verifyProof(keys, input({ accessToken: 'dev-jeton-facticf' }))).toBe(false);
  });

  it("refuse un octet changé dans l'URL", () => {
    expect(verifyProof(keys, input({ url: URL_.replace('0191f3a0', '0191f3a1') }))).toBe(false);
  });

  it("refuse un octet changé dans l'horodatage", () => {
    expect(verifyProof(keys, input({ timestamp: (ts + 1n).toString() }))).toBe(false);
  });

  it('accepte 19 minutes d’écart, dans les deux sens, et refuse 21 minutes', () => {
    const at = (minutes: number) => ticks(new Date(NOW.getTime() + minutes * 60_000));
    for (const minutes of [-19, 19]) {
      const t = at(minutes);
      expect(
        verifyProof(
          keys,
          input({ timestamp: t.toString(), proof: signWith(current.privateKey, TOKEN, URL_, t) }),
        ),
      ).toBe(true);
    }
    for (const minutes of [-21, 21]) {
      const t = at(minutes);
      expect(
        verifyProof(
          keys,
          input({ timestamp: t.toString(), proof: signWith(current.privateKey, TOKEN, URL_, t) }),
        ),
      ).toBe(false);
    }
  });

  it('compare les tics sans perte : un horodatage au-delà de 2^53 et impair reste exact', () => {
    // Converti en nombre flottant, ce tic serait arrondi et la signature ne correspondrait plus.
    const odd = ts + 1n;
    expect(BigInt(Number(odd))).not.toBe(odd);
    const proof = signWith(current.privateKey, TOKEN, URL_, odd);
    expect(verifyProof(keys, input({ timestamp: odd.toString(), proof }))).toBe(true);
  });

  describe('rotation de clé', () => {
    const rotated = newKey();

    it("accepte une demande signée par l'ancienne clé quand l'hôte la connaît encore", () => {
      const stale: ProofKeys = { current: rotated.publicKey, old: current.publicKey };
      expect(verifyProof(stale, input({ proofOld: 'x' }))).toBe(true);
    });

    it("accepte l'ancienne signature de Collabora avec la clé courante de l'hôte", () => {
      // Collabora a tourné : `proof` vient de sa nouvelle clé, `proofOld` de l'ancienne, que l'hôte
      // possède encore comme clé courante.
      const hostKeys: ProofKeys = { current: current.publicKey, old: current.publicKey };
      const result = verifyProof(
        hostKeys,
        input({
          proof: signWith(rotated.privateKey, TOKEN, URL_, ts),
          proofOld: signWith(current.privateKey, TOKEN, URL_, ts),
        }),
      );
      expect(result).toBe(true);
    });

    it("refuse un proofOld valable avec l'ancienne clé de l'hôte quand proof est faux", () => {
      // Seule la clé courante de l'hôte vérifie `proofOld` : l'ancienne n'y est pas admise.
      const stranger = newKey();
      expect(
        verifyProof(
          keys,
          input({
            proof: signWith(stranger.privateKey, TOKEN, URL_, ts),
            proofOld: signWith(old.privateKey, TOKEN, URL_, ts),
          }),
        ),
      ).toBe(false);
    });

    it('refuse une clé inconnue', () => {
      const stranger = newKey();
      expect(
        verifyProof(
          keys,
          input({
            proof: signWith(stranger.privateKey, TOKEN, URL_, ts),
            proofOld: signWith(stranger.privateKey, TOKEN, URL_, ts),
          }),
        ),
      ).toBe(false);
    });
  });

  describe('entrées fausses : false, jamais d’exception', () => {
    const bad = ['', ' ', '!!!', 'not base64', 'AAAA', 'é', '=', 'a'.repeat(10_000)];
    it.each(bad)('proof = %j', (value) => {
      expect(verifyProof(keys, input({ proof: value, proofOld: value }))).toBe(false);
    });

    it('en-têtes absents', () => {
      expect(
        verifyProof(keys, input({ proof: undefined as never, proofOld: undefined as never })),
      ).toBe(false);
    });

    it.each(['', 'abc', '-1', '1.5', '1e18', ' 5', '99999999999999999999999', '0x10'])(
      'horodatage %j',
      (value) => {
        expect(verifyProof(keys, input({ timestamp: value }))).toBe(false);
      },
    );

    it('horodatage absent ou date invalide', () => {
      expect(verifyProof(keys, input({ timestamp: undefined as never }))).toBe(false);
      expect(verifyProof(keys, input({ now: new Date(Number.NaN) }))).toBe(false);
    });

    it('jeton ou URL absents', () => {
      expect(verifyProof(keys, input({ accessToken: undefined as never }))).toBe(false);
      expect(verifyProof(keys, input({ url: undefined as never }))).toBe(false);
    });

    it('signature de bonne longueur mais fausse', () => {
      const wrong = Buffer.alloc(256, 7).toString('base64');
      expect(verifyProof(keys, input({ proof: wrong, proofOld: wrong }))).toBe(false);
    });
  });

  it('une clé publique recréée depuis le JWK vérifie de la même façon', () => {
    const jwk = current.publicKey.export({ format: 'jwk' });
    const rebuilt = createPublicKey({ key: jwk, format: 'jwk' });
    expect(verifyProof({ current: rebuilt, old: rebuilt }, input())).toBe(true);
  });
});

// Demande réelle de Collabora CODE 26.04.6.2 (jeton factice) et clé publique de sa découverte.
// Aucune clé privée dans le dépôt : voir fixtures/.
describe('verifyProof, cas réel', () => {
  const fixture = (name: string) =>
    readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
  const captured = JSON.parse(fixture('signed-request.json')) as {
    capturedAt: string;
    accessToken: string;
    url: string;
    timestamp: string;
    proof: string;
    proofOld: string;
  };
  const keys = () =>
    createOfficeDiscovery({
      baseUrl: 'http://office.internal.test:9980',
      fetch: () => Promise.resolve(new Response(fixture('discovery.xml'))),
    }).proofKeys();
  const input = (overrides: Record<string, unknown> = {}) => ({
    ...captured,
    now: new Date(captured.capturedAt),
    ...overrides,
  });

  it('accepte la signature de Collabora', async () => {
    expect(verifyProof(await keys(), input())).toBe(true);
  });

  it('refuse la même demande vingt et une minutes plus tard', async () => {
    const later = new Date(new Date(captured.capturedAt).getTime() + 21 * 60_000);
    expect(verifyProof(await keys(), input({ now: later }))).toBe(false);
  });

  it('refuse un autre hôte, un autre chemin ou un autre jeton', async () => {
    const k = await keys();
    expect(
      verifyProof(k, input({ url: captured.url.replace('127.0.0.1:3000', 'evil.test') })),
    ).toBe(false);
    expect(verifyProof(k, input({ url: captured.url.replace('0191f3a0', '0191f3a1') }))).toBe(
      false,
    );
    expect(verifyProof(k, input({ accessToken: 'dev-autre-jeton' }))).toBe(false);
  });
});
