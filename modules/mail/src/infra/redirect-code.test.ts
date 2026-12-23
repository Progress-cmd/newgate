import { describe, expect, it } from 'vitest';
import { codeMatches, hashCode, newCode } from './redirect-code.ts';

describe('confirmation code', () => {
  it('has eight digits and only matches the redirection it was made for', () => {
    const code = newCode();
    expect(code).toMatch(/^\d{8}$/);
    expect(newCode()).not.toBe(code);
    const hash = hashCode('id-1', code);
    expect(hash).not.toContain(code);
    expect(codeMatches('id-1', code, hash)).toBe(true);
    expect(codeMatches('id-2', code, hash)).toBe(false);
    expect(codeMatches('id-1', '00000000', hash)).toBe(code === '00000000');
  });
});
