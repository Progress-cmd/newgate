const MODULE_NAME = /^[a-z][a-z0-9_]{1,30}$/;
/** Schémas système ou réservés au socle : jamais utilisables comme nom de module. */
const RESERVED = /^(public|information_schema|pg_.*|newgate.*)$/;

export class InvalidModuleNameError extends Error {
  constructor() {
    super('Nom de module invalide : attendu ^[a-z][a-z0-9_]{1,30}$, hors noms réservés');
    this.name = 'InvalidModuleNameError';
  }
}

/** Valide un nom de module avant qu'il serve d'identifiant SQL (schéma, rôle). */
export function assertModuleName(name: string): void {
  if (!MODULE_NAME.test(name) || RESERVED.test(name)) throw new InvalidModuleNameError();
}

export function moduleRole(name: string): string {
  assertModuleName(name);
  return `ng_${name}`;
}

/** Rôle du relais de l'outbox du module : lecture de `<schéma>.outbox`, tous tenants, et rien d'autre. */
export function relayRole(name: string): string {
  assertModuleName(name);
  return `ngr_${name}`;
}

/**
 * Rôle d'analyse du module (D-89) : se connecte pour écrire un verdict, limité par colonnes (migration du
 * module). Fraîchement provisionné, il n'a que l'usage du schéma.
 */
export function scanRole(name: string): string {
  assertModuleName(name);
  return `ngw_${name}`;
}

export function moduleSchema(name: string): string {
  assertModuleName(name);
  return name;
}
