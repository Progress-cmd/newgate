import { describe, expect, it } from 'vitest';
import { effectiveMaxFileBytes, quotaLimitBytes } from './quota.ts';

describe('quota', () => {
  it('converts storageGb to bytes (binary gigabytes)', () => {
    expect(quotaLimitBytes({ storageGb: 5 })).toBe(5 * 2 ** 30);
    expect(quotaLimitBytes({ storageGb: 0 })).toBe(0);
  });

  it('takes the smaller of the entitlement and the deployment cap', () => {
    expect(effectiveMaxFileBytes({ maxFileSizeMb: 250 }, 10 * 2 ** 30)).toBe(250 * 2 ** 20);
    expect(effectiveMaxFileBytes({ maxFileSizeMb: 20480 }, 2 ** 30)).toBe(2 ** 30);
  });
});
