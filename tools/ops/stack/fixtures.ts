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

export function exampleInstance(): Record<string, unknown> {
  return parse(readFileSync(EXAMPLE_FILE, 'utf8')) as Record<string, unknown>;
}
