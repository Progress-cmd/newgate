import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy } from './csp.ts';
import { emitCspEnv } from './emit-csp.ts';

describe('emitCspEnv', () => {
  it('emits the strict policy for the configured issuer origin', () => {
    expect(emitCspEnv({ VITE_OIDC_ISSUER: 'https://auth.example.test/realms/newgate' })).toBe(
      `NEWGATE_CSP=${contentSecurityPolicy({ mode: 'strict', issuerOrigin: 'https://auth.example.test' })}\n`,
    );
  });

  it('uses the same default issuer as the build', () => {
    expect(emitCspEnv({})).toContain("connect-src 'self' https://auth.newgate.localhost;");
  });

  it('rejects a non-https issuer', () => {
    expect(() =>
      emitCspEnv({ VITE_OIDC_ISSUER: 'http://auth.example.test/realms/newgate' }),
    ).toThrow('https://');
  });

  it('never allows inline or eval scripts', () => {
    const line = emitCspEnv({ VITE_OIDC_ISSUER: 'https://auth.example.test/realms/newgate' });
    expect(line).not.toContain('unsafe-inline');
    expect(line).not.toContain('unsafe-eval');
    expect(line.split('\n').filter(Boolean)).toHaveLength(1);
  });
});
