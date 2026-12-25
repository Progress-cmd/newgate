// Connexion par navigateur scriptée : second facteur (TOTP, RFC 6238), à l'enrôlement puis ensuite.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserLogin, formNamed, totp } from './browser-login.ts';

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

describe('browserLogin', () => {
  const ISSUER = 'https://auth.example.test/realms/r';
  const APP = 'https://app.example.test/auth/callback';
  const form = (id: string, extra = '') =>
    `<form id="${id}" action="${ISSUER}/${id}" method="post">${extra}</form>`;

  /** Realm qui sert `pages` une à une, puis renvoie vers l'application avec un code. */
  function realm(pages: string[], posted: URLSearchParams[]) {
    return ((input: string | URL, init?: RequestInit) => {
      if (String(input).endsWith('/token')) {
        return Promise.resolve(Response.json({ access_token: 'jeton' }));
      }
      if (init?.body !== undefined) posted.push(init.body as URLSearchParams);
      const page = pages.shift();
      return Promise.resolve(
        page === undefined
          ? new Response(null, { status: 302, headers: { location: `${APP}?code=c` } })
          : new Response(page),
      );
    }) as typeof fetch;
  }
  const login = (send: typeof fetch, secondFactor: { secret?: Buffer }) =>
    browserLogin(
      { username: 'u', password: 'p' },
      { issuer: ISSUER, redirectUri: APP, fetch: send, secondFactor },
    );

  it('keeps the enrolled secret, and answers the code form with it at the next login', async () => {
    const secondFactor: { secret?: Buffer } = {};
    const posted: URLSearchParams[] = [];
    const setup = form(
      'kc-totp-settings-form',
      '<input type="hidden" name="totpSecret" value="12345678901234567890">',
    );
    await login(realm([form('kc-form-login'), setup], posted), secondFactor);
    expect(secondFactor.secret?.toString()).toBe('12345678901234567890');

    const before = totp(Buffer.from('12345678901234567890'));
    await expect(
      login(realm([form('kc-form-login'), form('kc-otp-login-form')], posted), secondFactor),
    ).resolves.toBe('jeton');
    const after = totp(Buffer.from('12345678901234567890'));
    expect([before, after]).toContain(posted.at(-1)?.get('otp'));
  });

  describe('a code refused because its 30 seconds ended while it was checked', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('is followed by the next one, never by the same, within a login of the usual length', async () => {
      vi.useFakeTimers({ now: 29_900 });
      const secret = '12345678901234567890';
      const setup = form(
        'kc-totp-settings-form',
        `<input type="hidden" name="totpSecret" value="${secret}">`,
      );
      const posted: URLSearchParams[] = [];
      // Identifiant, mot de passe, puis des pages intermédiaires, comme Keycloak.
      const pages = [
        ...Array.from({ length: 5 }, () => form('kc-form-login')),
        setup,
        setup,
        setup,
      ];
      const done = login(realm(pages, posted), {});
      await vi.advanceTimersByTimeAsync(60_000);
      await expect(done).resolves.toBe('jeton');
      const codes = posted.map((p) => p.get('totp')).filter((c) => c !== null);
      expect(codes).toEqual([29_900, 30_000, 60_000].map((at) => totp(Buffer.from(secret), at)));
    });
  });

  it('says so when a code is asked and no secret is known', async () => {
    await expect(login(realm([form('kc-otp-login-form')], []), {})).rejects.toThrow(
      /kc-otp-login-form/,
    );
  });
});
