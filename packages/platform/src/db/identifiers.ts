const MODULE_NAME = /^[a-z][a-z0-9_]{1,30}$/;

export class InvalidModuleNameError extends Error {
  constructor() {
    super('Nom de module invalide : attendu ^[a-z][a-z0-9_]{1,30}$');
    this.name = 'InvalidModuleNameError';
  }
}

/** Valide un nom de module avant qu'il serve d'identifiant SQL (schéma, rôle). */
export function assertModuleName(name: string): void {
  if (!MODULE_NAME.test(name)) throw new InvalidModuleNameError();
}

export function moduleRole(name: string): string {
  assertModuleName(name);
  return `ng_${name}`;
}

export function moduleSchema(name: string): string {
  assertModuleName(name);
  return name;
}
