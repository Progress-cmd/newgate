// Configuration d'instance des tests : celle de l'exemple du dépôt.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export const EXAMPLE_FILE = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'infra',
  'instance.example',
  'instance.yaml',
);

/** L'exemple avec le mail activé : section `mail` et hôte de contenu (D-77). */
export function exampleMailInstance(mail: Record<string, unknown>): Record<string, unknown> {
  const example = exampleInstance();
  return {
    ...example,
    hosts: { ...(example.hosts as object), content: 'newgate-content.example.org' },
    mail,
  };
}

export function exampleInstance(): Record<string, unknown> {
  return parse(readFileSync(EXAMPLE_FILE, 'utf8')) as Record<string, unknown>;
}
