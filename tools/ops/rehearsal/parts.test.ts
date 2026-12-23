import { describe, expect, it } from 'vitest';
import { rehearsalPlan } from './parts.ts';

describe('rehearsalPlan', () => {
  it('runs everything when no part is asked, as on a developer machine', () => {
    expect(rehearsalPlan(undefined)).toEqual({ backup: true, failures: true });
    expect(rehearsalPlan('')).toEqual({ backup: true, failures: true });
  });

  it('runs the asked part only', () => {
    expect(rehearsalPlan('backup')).toEqual({ backup: true, failures: false });
    expect(rehearsalPlan('failures')).toEqual({ backup: false, failures: true });
  });

  it('refuses an unknown part rather than rehearse nothing', () => {
    expect(() => rehearsalPlan('sauvegarde')).toThrow('sauvegarde');
  });
});
