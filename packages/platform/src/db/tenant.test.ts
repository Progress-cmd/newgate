import { describe, expect, it } from 'vitest';
import { InvalidTenantIdError, parseTenantId } from './tenant.ts';

describe('parseTenantId', () => {
  it('accepts an uppercase UUIDv7 and lowercases it', () => {
    expect(parseTenantId('01936F4C-8B2A-7C3D-9E4F-0123456789AB')).toBe(
      '01936f4c-8b2a-7c3d-9e4f-0123456789ab',
    );
  });

  it.each(['', 'not-a-uuid', '00000000-0000-0000-0000-000000000000', "'; drop table x; --"])(
    'rejects %j',
    (value) => {
      expect(() => parseTenantId(value)).toThrow(InvalidTenantIdError);
    },
  );
});
