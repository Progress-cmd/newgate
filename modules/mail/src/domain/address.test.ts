import { describe, expect, it } from 'vitest';
import { newAddress, RESERVED_NAMES } from './address.ts';
import { AddressUnavailableError } from './errors.ts';

const domains = ['example.org', 'ancien.example.org'];

describe('newAddress (D-105)', () => {
  it.each([
    ['achats@example.org', 'achats@example.org'],
    [' Achats.2027@Example.org ', 'achats.2027@example.org'],
    ['a@ancien.example.org', 'a@ancien.example.org'],
    [`${'a'.repeat(64)}@example.org`, `${'a'.repeat(64)}@example.org`],
  ])('accepts %j', (raw, expected) => {
    expect(newAddress(raw, domains)).toBe(expected);
  });

  it.each([
    '',
    'achats',
    '@example.org',
    'achats@',
    'achats@autre.test',
    'achats@sous.example.org',
    'a b@example.org',
    'a+b@example.org',
    '.a@example.org',
    'a.@example.org',
    'a..b@example.org',
    '-a@example.org',
    'é@example.org',
    'a@b@example.org',
    'a\n@example.org',
    `${'a'.repeat(65)}@example.org`,
  ])('refuses %j', (raw) => {
    expect(() => newAddress(raw, domains)).toThrow();
  });

  it.each([...RESERVED_NAMES, 'Postmaster', 'ABUSE'])(
    'answers « unavailable » for the reserved name %s, as for a taken address',
    (name) => {
      expect(() => newAddress(`${name}@example.org`, domains)).toThrow(AddressUnavailableError);
    },
  );

  it('reserves every name a certificate authority may write to (CA/B Forum)', () => {
    for (const name of ['admin', 'administrator', 'webmaster', 'hostmaster', 'postmaster']) {
      expect(RESERVED_NAMES.has(name)).toBe(true);
    }
  });
});
