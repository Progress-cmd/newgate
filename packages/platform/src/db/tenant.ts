export type TenantId = string & { readonly __brand: 'TenantId' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NIL = '00000000-0000-0000-0000-000000000000';

export class InvalidTenantIdError extends Error {
  constructor() {
    super('Identifiant de tenant invalide : UUID attendu');
    this.name = 'InvalidTenantIdError';
  }
}

export function parseTenantId(value: string): TenantId {
  if (!UUID.test(value) || value === NIL) throw new InvalidTenantIdError();
  return value.toLowerCase() as TenantId;
}
