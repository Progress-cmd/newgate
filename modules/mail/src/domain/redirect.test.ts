import { describe, expect, it } from 'vitest';
import { RedirectDestinationError } from './errors.ts';
import { redirectDestination } from './redirect.ts';

const own = ['alice@example.org', 'achats@example.org'];
const TECHNICAL = 'dav.example.org';

describe('redirectDestination', () => {
  it('accepts an outside address, and one of a colleague', () => {
    expect(redirectDestination(' Alice.Martin@Autre.Example ', own, TECHNICAL)).toBe(
      'alice.martin@autre.example',
    );
    expect(redirectDestination('bob@example.org', own, TECHNICAL)).toBe('bob@example.org');
  });

  it('refuses a loop to oneself, the technical domain and what is not one address', () => {
    for (const raw of [
      'Achats@example.org',
      '0190c3d2-0000-7000-8000-00000000a11c@dav.example.org',
      'a@example.net, b@example.net',
      'a@example.net\r\nBcc: b@example.net',
      '"a b"@example.net',
      '<a@example.net>',
      'a@localhost',
      'a@[192.0.2.1]',
      'é@example.net',
      `${'a'.repeat(65)}@example.net`,
      '',
    ]) {
      expect(() => redirectDestination(raw, own, TECHNICAL), raw).toThrow(RedirectDestinationError);
    }
  });
});
