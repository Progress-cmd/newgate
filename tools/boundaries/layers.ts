/** Couche de chaque module métier (docs/02-architecture.md §4). Un module ne dépend que de couches strictement inférieures. */
export const layers: Readonly<Record<string, number>> = {
  tenancy: 1,
  identity: 2,
  authz: 3,
  audit: 3,
  notifications: 3,
  drive: 4,
  mail: 4,
  chat: 4,
  search: 4,
  pages: 5,
  calendar: 5,
  contacts: 5,
  meet: 6,
  ai: 6,
  admin: 7,
  importer: 7,
};
