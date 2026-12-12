import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** Valeurs propres à une instance, injectées dans `infra/stalwart/plan.ndjson.tmpl` (D-66). */
export interface StalwartPlanValues {
  /** Émetteur des jetons dérivés : `core` (D-61). */
  issuerUrl: string;
  /** Domaine technique des comptes DAV (`<userId>@<domaine>`, arbitrage E6). */
  technicalDomain: string;
  /** Adresse de l'unique écoute HTTP de Stalwart (`hôte:port`). */
  httpBind: string;
}

const TEMPLATE_URL = new URL('../../../infra/stalwart/plan.ndjson.tmpl', import.meta.url);

/**
 * Rend le plan NDJSON appliqué par `stalwart-cli apply`. Un espace réservé est toujours une chaîne
 * JSON entière (`"{{nom}}"`) et il est remplacé par l'encodage JSON de la valeur : une valeur ne
 * peut donc pas sortir de sa chaîne ni ajouter de propriété.
 */
export function renderStalwartPlan(
  values: StalwartPlanValues,
  template: string = readFileSync(TEMPLATE_URL, 'utf8'),
): string {
  const known = values as unknown as Record<string, unknown>;
  const rendered = template.replace(/"\{\{(\w+)\}\}"/g, (_match, name: string) => {
    if (!Object.hasOwn(known, name)) throw new Error(`no value for placeholder ${name}`);
    return JSON.stringify(known[name]);
  });
  if (rendered.includes('{{')) {
    throw new Error('a placeholder must be a whole JSON string, such as "{{name}}"');
  }
  rendered.split('\n').forEach((line, index) => {
    if (line.trim() === '') return;
    try {
      JSON.parse(line);
    } catch {
      throw new Error(`plan line ${String(index + 1)} is not JSON`);
    }
  });
  return rendered;
}

/**
 * Mot de passe de l'administrateur du mode récupération : hexadécimal, comme deploy.sh. Avec un
 * « - » en tête, stalwart-cli le lirait comme une option ; avec un « _ », Stalwart le prendrait
 * pour un hachage (BSDi crypt) et refuserait la connexion (401).
 */
export function recoveryAdminPassword(): string {
  return randomBytes(24).toString('hex');
}
