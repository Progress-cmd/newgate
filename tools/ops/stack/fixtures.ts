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

/** L'exemple avec le mail activé : section `mail`, hôtes de contenu (D-77) et du MX (D-82). */
export function exampleMailInstance(mail: Record<string, unknown>): Record<string, unknown> {
  const example = exampleInstance();
  return {
    ...example,
    hosts: {
      ...(example.hosts as object),
      content: 'newgate-content.example.org',
      mail: 'newgate-mail.example.org',
    },
    traefik: { ...(example.traefik as object), acmeFile: '/srv/data/traefik/acme.json' },
    mail,
  };
}

/** Une instance (l'exemple par défaut) avec l'éditeur Office : `hosts.office` (D-85). */
export function withOffice(
  raw: Record<string, unknown> = exampleInstance(),
): Record<string, unknown> {
  return { ...raw, hosts: { ...(raw.hosts as object), office: 'newgate-office.example.org' } };
}

/** Une instance (l'exemple par défaut) avec l'origine de contenu : `hosts.content` (D-94). */
export function withContent(
  raw: Record<string, unknown> = exampleInstance(),
): Record<string, unknown> {
  return { ...raw, hosts: { ...(raw.hosts as object), content: 'newgate-content.example.org' } };
}

export function exampleInstance(): Record<string, unknown> {
  return parse(readFileSync(EXAMPLE_FILE, 'utf8')) as Record<string, unknown>;
}
