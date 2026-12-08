import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, RUNTIME_ISSUER_ORIGIN } from './csp.ts';
import { emitCspTemplate } from './emit-csp.ts';

describe('emitCspTemplate', () => {
  it('emits the runtime policy, completed by the image at start-up', () => {
    expect(emitCspTemplate()).toBe(`${contentSecurityPolicy({ mode: 'runtime' })}\n`);
    expect(emitCspTemplate()).toContain(`connect-src 'self' ${RUNTIME_ISSUER_ORIGIN};`);
  });

  it('never allows inline or eval scripts, on a single line', () => {
    const line = emitCspTemplate();
    expect(line).not.toContain('unsafe-inline');
    expect(line).not.toContain('unsafe-eval');
    expect(line.split('\n').filter(Boolean)).toHaveLength(1);
  });
});
