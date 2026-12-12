import { describe, expect, it } from 'vitest';
import { loadWebConfig } from './config-env.ts';

describe('web config from the build environment', () => {
  it('defaults to the development stack', () => {
    expect(loadWebConfig({})).toEqual({
      oidcIssuer: 'https://auth.newgate.localhost/realms/newgate',
      oidcClientId: 'newgate-web',
      sourceUrl: null,
      contentOrigin: 'https://content.newgate.localhost',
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
    });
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

  it('rejects a non-https issuer', () => {
    expect(() => loadWebConfig({ VITE_OIDC_ISSUER: 'http://id.example.org/realms/x' })).toThrow(
      'VITE_OIDC_ISSUER',
    );
  });
});
