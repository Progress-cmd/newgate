// Connexion par navigateur scriptée : le code TOTP de l'enrôlement du second facteur (RFC 6238).
import { describe, expect, it } from 'vitest';
import { formNamed, totp } from './browser-login.ts';

describe('totp', () => {
  it('matches the SHA-1 test vectors of RFC 6238, on 6 digits', () => {
    const secret = Buffer.from('12345678901234567890');
    expect(totp(secret, 59_000)).toBe('287082');
    expect(totp(secret, 1_111_111_109_000)).toBe('081804');
    expect(totp(secret, 20_000_000_000_000)).toBe('353130');
  });
});

describe('formNamed', () => {
  it('finds a form by id whatever the order of its attributes, with its decoded action', () => {
    const html = `<form id="kc-form-login" action="https://a/x?s=1&amp;t=2" method="post"><input name="u"></form>
<form action="https://a/totp?c=3&amp;d=4" class="f" id="kc-totp-settings-form" method="post"><input type="hidden" name="totpSecret" value="abc"></form>`;
    expect(formNamed(html, 'kc-form-login')?.action).toBe('https://a/x?s=1&t=2');
    const setup = formNamed(html, 'kc-totp-settings-form');
    expect(setup?.action).toBe('https://a/totp?c=3&d=4');
    expect(setup?.body).toContain('name="totpSecret"');
    expect(formNamed(html, 'absent')).toBeUndefined();
  });
});
