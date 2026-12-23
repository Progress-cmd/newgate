import { describe, expect, it } from 'vitest';
import { fetchWebConfig, parseWebConfig } from './config.ts';

const valid = {
  oidcIssuer: 'https://auth.example.org/realms/newgate',
  oidcClientId: 'newgate-web',
  sourceUrl: 'https://code.example.org/newgate',
  contentOrigin: 'https://content.example.org',
  webmail: true,
};

function fakeFetch(response: Response) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fn = (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(response);
  };
  return { fn, calls };
}

describe('runtime web config', () => {
  it('parses the configuration served by the image', () => {
    expect(parseWebConfig(valid)).toEqual(valid);
  });

  it('treats an empty source URL as absent', () => {
    expect(parseWebConfig({ ...valid, sourceUrl: '' }).sourceUrl).toBeNull();
  });

  // La visionneuse a une origine de contenu sans webmail (D-94) : seul ce champ dit qu'il y a du mail.
  it('has a webmail only when told so, strictly', () => {
    expect(parseWebConfig({ ...valid, webmail: undefined }).webmail).toBe(false);
    expect(parseWebConfig({ ...valid, webmail: false }).webmail).toBe(false);
    expect(parseWebConfig(valid).webmail).toBe(true);
    for (const webmail of ['true', 'false', 1, null, {}]) {
      expect(() => parseWebConfig({ ...valid, webmail })).toThrow('webmail');
    }
  });

  it('has no content origin when it is empty or absent', () => {
    expect(parseWebConfig({ ...valid, contentOrigin: '' }).contentOrigin).toBeNull();
    expect(parseWebConfig({ ...valid, contentOrigin: undefined }).contentOrigin).toBeNull();
    expect(() => parseWebConfig({ ...valid, contentOrigin: 'http://x.test' })).toThrow(
      'contentOrigin',
    );
  });

  it('rejects a non-https issuer or source URL, naming the key', () => {
    expect(() => parseWebConfig({ ...valid, oidcIssuer: 'http://auth.example.org/r' })).toThrow(
      'oidcIssuer',
    );
    expect(() => parseWebConfig({ ...valid, sourceUrl: 'javascript:alert(1)' })).toThrow(
      'sourceUrl',
    );
  });

  it('rejects a missing client id or a value that is not an object', () => {
    expect(() => parseWebConfig({ ...valid, oidcClientId: '' })).toThrow('oidcClientId');
    expect(() => parseWebConfig(null)).toThrow('config.json');
    expect(() => parseWebConfig('x')).toThrow('config.json');
  });

  it('fetches /config.json without cache', async () => {
    const { fn, calls } = fakeFetch(Response.json(valid));
    await expect(fetchWebConfig(fn)).resolves.toEqual(valid);
    expect(calls).toEqual([{ url: '/config.json', init: { cache: 'no-store' } }]);
  });

  it('fails on an error status or malformed JSON', async () => {
    await expect(fetchWebConfig(fakeFetch(new Response('', { status: 503 })).fn)).rejects.toThrow(
      '503',
    );
    await expect(fetchWebConfig(fakeFetch(new Response('{oops')).fn)).rejects.toThrow(
      'config.json',
    );
  });
});
