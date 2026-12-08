import { describe, expect, it } from 'vitest';
import { clientAddressKey, isPrivateIpv4Cidr } from './net.ts';

describe('isPrivateIpv4Cidr', () => {
  it.each(['10.0.0.0/8', '172.18.0.0/16', '172.16.0.0/12', '192.168.1.0/24', '10.1.2.3/32'])(
    'accepts %s',
    (cidr) => {
      expect(isPrivateIpv4Cidr(cidr)).toBe(true);
    },
  );

  it.each([
    '0.0.0.0/0',
    '8.8.8.0/24',
    '10.0.0.0/7',
    '172.32.0.0/16',
    '192.168.0.0/15',
    '10.0.0.0/33',
    '256.0.0.0/8',
    'edge',
    '10.0.0.0',
  ])('rejects %s', (cidr) => {
    expect(isPrivateIpv4Cidr(cidr)).toBe(false);
  });
});

describe('clientAddressKey', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['::FFFF:203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2::1', '2001:db8:1:2::/64'],
    ['2001:db8:1:2:aaaa:bbbb:cccc:dddd', '2001:db8:1:2::/64'],
    ['2001:0db8:0001:0002::ffff', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    ['2001:db8:1:2:3:4:1.2.3.4', '2001:db8:1:2::/64'],
  ])('maps %s to %s', (ip, key) => {
    expect(clientAddressKey(ip)).toBe(key);
  });

  it('keeps an unparsable value as is (never throws)', () => {
    expect(clientAddressKey('unknown')).toBe('unknown');
  });
});
