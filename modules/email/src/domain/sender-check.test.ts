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
    expect(check(spf('pass', 'x@rebond.autre.test'))).toBe(true);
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
