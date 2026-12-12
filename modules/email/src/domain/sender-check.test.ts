import { describe, expect, it } from 'vitest';
import { senderVerified } from './sender-check.ts';

/** En-tête écrit par Stalwart 1.2.4 (relevé du 2026-12-12). */
const header = (...results: string[]) => ` dav.example.org;\r\n\t${results.join(';\r\n\t')}\r\n`;
const spf = (result: string, from: string) =>
  `spf=${result} (dav.example.org: designates) smtp.mailfrom=${from}`;
const from = [{ name: null, email: 'x@autre.test' }];

describe('senderVerified', () => {
  it('follows DMARC when the domain publishes a policy', () => {
    expect(senderVerified([header('dmarc=pass header.from=autre.test')], from)).toBe(true);
    expect(
      senderVerified(
        [header('dkim=pass header.d=mal.test', 'dmarc=fail header.from=autre.test')],
        from,
      ),
    ).toBe(false);
  });

  it('accepts DKIM or SPF of the same domain when there is no DMARC policy', () => {
    const none = 'dmarc=none header.from=autre.test policy.dmarc=none';
    const check = (...results: string[]) => senderVerified([header(...results, none)], from);
    expect(check('dkim=pass header.d=autre.test header.s=a')).toBe(true);
    expect(check('dkim=pass header.i=@autre.test header.s=a')).toBe(true);
    expect(check(spf('pass', 'x@autre.test'))).toBe(true);
    expect(check('dkim=pass header.d=mal.test header.s=a')).toBe(false);
    expect(check(spf('pass', 'x@pasautre.test'))).toBe(false);
    expect(check(spf('softfail', 'x@autre.test'))).toBe(false);
    expect(check()).toBe(false);
  });

  it('reads only the header written last, the first of the list: the others come from the sender', () => {
    const forged = header('dmarc=pass header.from=autre.test');
    expect(senderVerified([header('dmarc=fail header.from=autre.test'), forged], from)).toBe(false);
  });

  it('is not fooled by results written inside an address', () => {
    const evil = `"a; dmarc=pass header.from=autre.test; dkim=pass header.d=autre.test"@mal.test`;
    expect(
      senderVerified([header(spf('pass', evil), 'dmarc=fail header.from=autre.test')], from),
    ).toBe(false);
    expect(senderVerified([header(spf('pass', evil), 'dmarc=none')], from)).toBe(false);
  });

  it('is not fooled by a DKIM identity holding a space and a second property', () => {
    const none = 'dmarc=none header.from=autre.test policy.dmarc=none';
    const check = (dkim: string) => senderVerified([header(`dkim=pass ${dkim}`, none)], from);
    // `i=` accepte `=20` : Stalwart recopie la valeur, entre guillemets.
    expect(check('header.i="x header.d=autre.test y@mal.test" header.s=a')).toBe(false);
    expect(check('header.i="a@autre.test" b@mal.test" header.s=a')).toBe(false);
    expect(check('header.i=a@autre.test@mal.test header.s=a')).toBe(false);
    expect(check('header.i=a@autre.test" b@mal.test header.s=a')).toBe(false);
    expect(check('reason="header.d=autre.test" header.d=mal.test header.s=a')).toBe(false);
  });

  it('lets a parent domain vouch for its subdomains, never the reverse', () => {
    const none = 'dmarc=none header.from=x';
    const check = (signer: string, sender: string) =>
      senderVerified(
        [header(`dkim=pass header.d=${signer} header.s=a`, none)],
        [{ name: null, email: `x@${sender}` }],
      );
    expect(check('autre.test', 'lettre.autre.test')).toBe(true);
    // Un hébergeur donne des sous-domaines à n'importe qui.
    expect(check('mal.hebergeur.test', 'hebergeur.test')).toBe(false);
  });

  it('answers at once for a huge hostile header, without trusting it', () => {
    const started = performance.now();
    const hostile = `spf=pass ${' smtp.mailfrom=@'.repeat(32_000)} `;
    expect(senderVerified([header(hostile, 'dmarc=none')], from)).toBe(false);
    expect(senderVerified([header(hostile.slice(0, 8_000), 'dmarc=none')], from)).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);
  });

  it('knows nothing of a message that did not come through the MX', () => {
    expect(senderVerified([], from)).toBeNull();
    expect(senderVerified(null, from)).toBeNull();
  });

  it('never verifies a message with several authors or none', () => {
    const passed = [header('dmarc=pass header.from=autre.test')];
    expect(senderVerified(passed, [...from, { name: null, email: 'y@mal.test' }])).toBe(false);
    expect(senderVerified(passed, [])).toBe(false);
  });
});
