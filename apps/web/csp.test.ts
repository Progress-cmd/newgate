// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, RUNTIME_CONTENT_ORIGIN, RUNTIME_ISSUER_ORIGIN } from './csp.ts';

const issuerOrigin = 'https://auth.newgate.localhost';

function directives(policy: string): Map<string, string[]> {
  const parsed = new Map<string, string[]>();
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name !== undefined && name !== '') parsed.set(name, sources);
  }
  return parsed;
}

const strict = directives(contentSecurityPolicy({ mode: 'strict', issuerOrigin }));
const dev = directives(
  contentSecurityPolicy({ mode: 'dev', issuerOrigin, hmrOrigin: 'wss://newgate.localhost' }),
);

describe('content security policy', () => {
  it('strict CSP forbids inline and eval scripts', () => {
    expect(strict.get('script-src')).toEqual(["'self'"]);
    expect(strict.get('style-src')).toEqual(["'self'"]);
    expect([...strict.values()].flat().filter((s) => s.startsWith("'unsafe-"))).toEqual([]);
  });

  it('strict CSP allows only the issuer as external origin', () => {
    const keywords = new Set(["'self'", "'none'", 'data:']);
    const external = new Set([...strict.values()].flat().filter((s) => !keywords.has(s)));
    expect([...external]).toEqual([issuerOrigin]);
    expect(strict.get('connect-src')).toEqual(["'self'", issuerOrigin]);
    // Renouvellement silencieux : Keycloak dans une iframe, qui revient sur silent-renew.html.
    expect(strict.get('frame-src')).toEqual(["'self'", issuerOrigin]);
  });

  it('strict CSP locks the document down', () => {
    expect(strict.get('default-src')).toEqual(["'self'"]);
    expect(strict.get('object-src')).toEqual(["'none'"]);
    expect(strict.get('base-uri')).toEqual(["'none'"]);
    expect(strict.get('frame-ancestors')).toEqual(["'self'"]);
    expect(strict.get('form-action')).toEqual(["'self'", issuerOrigin]);
  });

  it('lets the messages of the content origin in a frame, and nowhere else (D-77)', () => {
    const contentOrigin = 'https://content.newgate.localhost';
    const withContent = directives(
      contentSecurityPolicy({ mode: 'strict', issuerOrigin, contentOrigin }),
    );
    for (const [name, sources] of withContent) {
      const base = strict.get(name) ?? [];
      expect(sources, name).toEqual(name === 'frame-src' ? [...base, contentOrigin] : base);
    }
    expect(() =>
      contentSecurityPolicy({ mode: 'strict', issuerOrigin, contentOrigin: 'https://x; a' }),
    ).toThrow('contentOrigin');
  });

  it('dev CSP adds only what hot reload needs', () => {
    const added: string[] = [];
    for (const [name, sources] of dev) {
      const base = strict.get(name) ?? [];
      for (const source of sources) if (!base.includes(source)) added.push(`${name} ${source}`);
    }
    expect(added.sort()).toEqual([
      'connect-src wss://newgate.localhost',
      "script-src 'unsafe-inline'",
      "style-src 'unsafe-inline'",
    ]);
    expect([...dev.keys()]).toEqual([...strict.keys()]);
  });

  it('rejects an issuer origin that is not https', () => {
    expect(() =>
      contentSecurityPolicy({ mode: 'strict', issuerOrigin: 'http://auth.example' }),
    ).toThrow();
    expect(() =>
      contentSecurityPolicy({
        mode: 'strict',
        issuerOrigin: "https://x; script-src 'unsafe-eval'",
      }),
    ).toThrow();
  });
  it('runtime CSP is the strict CSP with a placeholder issuer origin', () => {
    const runtime = contentSecurityPolicy({ mode: 'runtime' });
    expect(runtime).toContain(RUNTIME_ISSUER_ORIGIN);
    const contentOrigin = 'https://content.newgate.localhost';
    expect(
      runtime
        .replaceAll(RUNTIME_ISSUER_ORIGIN, issuerOrigin)
        .replace(RUNTIME_CONTENT_ORIGIN, contentOrigin),
    ).toBe(contentSecurityPolicy({ mode: 'strict', issuerOrigin, contentOrigin }));
  });
});
