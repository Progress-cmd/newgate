import { describe, expect, it } from 'vitest';
import { PLANS } from './catalog.ts';
import { entitlementOverridesSchema, resolveEntitlements } from './entitlements.ts';

describe('resolveEntitlements', () => {
  it('plan values apply', () => {
    expect(resolveEntitlements({ kind: 'organization', planId: 'pro', overrides: {} })).toEqual(
      PLANS.pro,
    );
  });

  it('overrides replace plan values', () => {
    expect(
      resolveEntitlements({
        kind: 'organization',
        planId: 'free',
        overrides: { storageGb: 42, customDomain: true },
      }),
    ).toEqual({ ...PLANS.free, storageGb: 42, customDomain: true });
  });

  it('a personal tenant never has more than one member', () => {
    expect(
      resolveEntitlements({ kind: 'personal', planId: 'business', overrides: { maxMembers: 10 } })
        .maxMembers,
    ).toBe(1);
  });
});

describe('entitlementOverridesSchema', () => {
  it.each([{ unknownKey: 1 }, { storageGb: -1 }, { maxMembers: 1.5 }, { customDomain: 'yes' }])(
    'rejects %j',
    (overrides) => {
      expect(entitlementOverridesSchema.safeParse(overrides).success).toBe(false);
    },
  );

  it('accepts a partial set of valid values', () => {
    expect(entitlementOverridesSchema.parse({ storageGb: 0, ssoSaml: true })).toEqual({
      storageGb: 0,
      ssoSaml: true,
    });
  });
});

describe('maxFileSizeMb (D-47)', () => {
  it('is a positive size for every plan, never above the plan storage', () => {
    for (const plan of Object.values(PLANS)) {
      expect(plan.maxFileSizeMb).toBeGreaterThan(0);
      expect(plan.maxFileSizeMb).toBeLessThanOrEqual(plan.storageGb * 1024);
    }
    expect([
      PLANS.free.maxFileSizeMb,
      PLANS.pro.maxFileSizeMb,
      PLANS.business.maxFileSizeMb,
    ]).toEqual([250, 10240, 20480]);
  });

  it('can be overridden', () => {
    expect(entitlementOverridesSchema.parse({ maxFileSizeMb: 1 })).toEqual({ maxFileSizeMb: 1 });
  });
});

describe('mailMaxMessageMb (D-78)', () => {
  it('grows with the plan, within the 50 MiB the mail server accepts', () => {
    expect([
      PLANS.free.mailMaxMessageMb,
      PLANS.pro.mailMaxMessageMb,
      PLANS.business.mailMaxMessageMb,
    ]).toEqual([10, 25, 50]);
  });

  it('can be overridden, never above what the mail server accepts', () => {
    expect(entitlementOverridesSchema.parse({ mailMaxMessageMb: 5 })).toEqual({
      mailMaxMessageMb: 5,
    });
    expect(entitlementOverridesSchema.safeParse({ mailMaxMessageMb: 51 }).success).toBe(false);
  });
});

describe('mailMaxAddresses (D-105)', () => {
  it('is 10 for every plan, and can be overridden', () => {
    expect(Object.values(PLANS).map((plan) => plan.mailMaxAddresses)).toEqual([10, 10, 10]);
    expect(entitlementOverridesSchema.parse({ mailMaxAddresses: 0 })).toEqual({
      mailMaxAddresses: 0,
    });
  });
});

describe('mailboxGb (D-120)', () => {
  it('gives 2, 25 and 50 GB per person, and can be overridden', () => {
    expect(Object.values(PLANS).map((plan) => plan.mailboxGb)).toEqual([2, 25, 50]);
    expect(entitlementOverridesSchema.parse({ mailboxGb: 5 })).toEqual({ mailboxGb: 5 });
  });
});
