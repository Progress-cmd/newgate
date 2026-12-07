import { describe, expect, it } from 'vitest';
import { assertRolePassword, scramVerifier, WeakRolePasswordError } from './scram.ts';

describe('scramVerifier', () => {
  it('uses the SCRAM-SHA-256 format with the given salt and iterations', () => {
    const v = scramVerifier('correct-horse-battery', {
      salt: Buffer.alloc(16, 1),
      iterations: 4096,
    });
    expect(v.startsWith('SCRAM-SHA-256$4096:AQEBAQEBAQEBAQEBAQEBAQ==$')).toBe(true);
    expect(v).toMatch(/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  });

  it('uses a random salt by default', () => {
    expect(scramVerifier('dev-ng-alpha-0123')).not.toBe(scramVerifier('dev-ng-alpha-0123'));
  });

  it('never contains the password', () => {
    expect(scramVerifier('dev-ng-alpha-0123')).not.toContain('dev-ng-alpha-0123');
  });
});

describe('assertRolePassword', () => {
  it.each(['short', 'contient des espaces!!', 'mot-de-passe-accentué-é'])('rejects %j', (pw) => {
    expect(() => {
      assertRolePassword(pw);
    }).toThrow(WeakRolePasswordError);
  });

  it('accepts a long printable ASCII password', () => {
    expect(() => {
      assertRolePassword('dev-ng-alpha-0123');
    }).not.toThrow();
  });
});
