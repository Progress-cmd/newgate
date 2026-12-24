// Relecture de la découverte quand une signature ne passe pas : une par minute pour tout le processus.
import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProofKeys } from '../infra/office/proof.ts';
import { createProofGuard } from './wopi-proof.ts';

const TOKEN = 'dev-jeton';
const URL_ = 'http://core.test:3000/wopi/files/x?access_token=dev-jeton';

const keyPair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const first = keyPair();
const second = keyPair();
const keysOf = (pair: { publicKey: KeyObject }): ProofKeys => ({
  current: pair.publicKey,
  old: pair.publicKey,
});

const sized = (value: Buffer) => {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(value.length);
  return Buffer.concat([head, value]);
};

function request(privateKey: KeyObject) {
  const ticks = BigInt(Date.now()) * 10_000n + 621_355_968_000_000_000n;
  const stamp = Buffer.alloc(8);
  stamp.writeBigInt64BE(ticks);
  const message = Buffer.concat([
    sized(Buffer.from(TOKEN)),
    sized(Buffer.from(URL_.toUpperCase())),
    sized(stamp),
  ]);
  const proof = sign('sha256', message, privateKey).toString('base64');
  return { accessToken: TOKEN, url: URL_, timestamp: String(ticks), proof, proofOld: proof };
}

/** Découverte fictive : `published` est ce que Collabora annonce, null s'il est injoignable. */
function fakeDiscovery(published: ProofKeys | null, cached: ProofKeys | null = null) {
  const fake = {
    published,
    cached,
    reads: 0,
    cachedProofKeys: () => fake.cached,
    proofKeys: async () => {
      fake.reads += 1;
      await Promise.resolve();
      if (fake.published === null) throw new Error('injoignable');
      fake.cached = fake.published;
      return fake.published;
    },
  };
  return fake;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('proof guard', () => {
  it('accepts a request signed with the known key, without reading the discovery', async () => {
    const discovery = fakeDiscovery(keysOf(first), keysOf(first));
    const guard = createProofGuard({ discovery });
    expect(await guard.accepts(request(first.privateKey))).toBe(true);
    expect(discovery.reads).toBe(0);
  });

  it('shares the first reading between simultaneous requests', async () => {
    const discovery = fakeDiscovery(keysOf(first));
    const guard = createProofGuard({ discovery });
    const all = await Promise.all(
      Array.from({ length: 5 }, () => guard.accepts(request(first.privateKey))),
    );
    expect(all).toEqual([true, true, true, true, true]);
    expect(discovery.reads).toBe(1);
  });

  it('accepts the next request after the key has changed', async () => {
    const discovery = fakeDiscovery(keysOf(first), keysOf(first));
    const guard = createProofGuard({ discovery });
    discovery.published = keysOf(second);
    expect(await guard.accepts(request(second.privateKey))).toBe(true);
    expect(await guard.accepts(request(first.privateKey))).toBe(false);
    expect(discovery.reads).toBe(1);
  });

  it('accepts requests again soon after a failed reading: the editor was only restarting', async () => {
    const discovery = fakeDiscovery(null);
    const guard = createProofGuard({ discovery });
    expect(await guard.accepts(request(first.privateKey))).toBe(false);
    discovery.published = keysOf(first);
    vi.advanceTimersByTime(5_000);
    expect(await guard.accepts(request(first.privateKey))).toBe(true);
  });

  it.each([
    ['a readable', keysOf(first), 60_000],
    ['an unreadable', null, 5_000],
  ])(
    'reads %s discovery once per delay, whatever the number of false proofs',
    async (_n, keys, delay) => {
      const onUnreadable = vi.fn();
      const discovery = fakeDiscovery(keys);
      const guard = createProofGuard({ discovery, onUnreadable });
      for (let i = 0; i < 100; i += 1) {
        expect(await guard.accepts(request(second.privateKey))).toBe(false);
      }
      expect(discovery.reads).toBe(1);
      expect(onUnreadable).toHaveBeenCalledTimes(keys === null ? 1 : 0);
      vi.advanceTimersByTime(delay - 1_000);
      await guard.accepts(request(second.privateKey));
      expect(discovery.reads).toBe(1);
      vi.advanceTimersByTime(1_000);
      await guard.accepts(request(second.privateKey));
      expect(discovery.reads).toBe(2);
    },
  );
});
