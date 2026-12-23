import { describe, expect, it } from 'vitest';
import { loadOfficeOrigin, loadWebConfig } from './config-env.ts';

describe('web config from the build environment', () => {
  it('defaults to the development stack', () => {
    expect(loadWebConfig({})).toEqual({
      oidcIssuer: 'https://auth.newgate.localhost/realms/newgate',
      oidcClientId: 'newgate-web',
      sourceUrl: null,
      contentOrigin: 'https://content.newgate.localhost',
      webmail: true,
    });
  });

  it('reads VITE_ variables', () => {
    expect(
      loadWebConfig({
        VITE_OIDC_ISSUER: 'https://id.example.org/realms/x',
        VITE_OIDC_CLIENT_ID: 'web',
        VITE_NEWGATE_SOURCE_URL: 'https://code.example.org/newgate',
      }),
    ).toEqual({
      oidcIssuer: 'https://id.example.org/realms/x',
      oidcClientId: 'web',
      sourceUrl: 'https://code.example.org/newgate',
      contentOrigin: 'https://content.newgate.localhost',
      webmail: true,
    });
  });

  it('can turn the webmail of the development stack off, with true or false only', () => {
    expect(loadWebConfig({ VITE_NEWGATE_WEBMAIL: 'false' }).webmail).toBe(false);
    expect(loadWebConfig({ VITE_NEWGATE_WEBMAIL: 'true' }).webmail).toBe(true);
    expect(() => loadWebConfig({ VITE_NEWGATE_WEBMAIL: 'no' })).toThrow('VITE_NEWGATE_WEBMAIL');
  });

  it('treats an empty source URL as absent', () => {
    expect(loadWebConfig({ VITE_NEWGATE_SOURCE_URL: '' }).sourceUrl).toBeNull();
  });

  it('rejects a non-https source URL', () => {
    expect(() => loadWebConfig({ VITE_NEWGATE_SOURCE_URL: 'javascript:alert(1)' })).toThrow(
      'VITE_NEWGATE_SOURCE_URL',
    );
    expect(() => loadWebConfig({ VITE_NEWGATE_SOURCE_URL: 'http://code.example.org' })).toThrow(
      'VITE_NEWGATE_SOURCE_URL',
    );
  });

  it('reads the editor origin, for the CSP only', () => {
    expect(loadOfficeOrigin({})).toBe('https://office.newgate.localhost');
    expect(loadOfficeOrigin({ VITE_NEWGATE_OFFICE_ORIGIN: 'https://office.example.org/x' })).toBe(
      'https://office.example.org',
    );
    expect(() => loadOfficeOrigin({ VITE_NEWGATE_OFFICE_ORIGIN: 'http://office' })).toThrow(
      'VITE_NEWGATE_OFFICE_ORIGIN',
    );
  });

  it('rejects a non-https issuer', () => {
    expect(() => loadWebConfig({ VITE_OIDC_ISSUER: 'http://id.example.org/realms/x' })).toThrow(
      'VITE_OIDC_ISSUER',
    );
  });
});
