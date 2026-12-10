// Images construites depuis le dépôt (contexte : la racine, filtrée par .dockerignore).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../devstack/dev-env.ts';

export type ImageName = 'core' | 'worker' | 'web' | 'stalwart';

export interface ImageSpec {
  name: ImageName;
  dockerfile: string;
  buildArgs: Record<string, string>;
  /** Dossier dont le contenu est inspecté par `images:check` (chemins interdits). */
  root: string;
  /** Contexte de construction, relatif à la racine du dépôt. Défaut : la racine. */
  context?: string;
  /** Construction longue : seulement quand l'image est nommée (workflow dédié). */
  slow?: boolean;
}

const STALWART_VERSION_KEYS = [
  'STALWART_TAG',
  'STALWART_COMMIT',
  'CLI_TAG',
  'CLI_COMMIT',
  'SPAM_RULES_TAG',
  'SPAM_RULES_COMMIT',
  'SPAM_RULES_GZ_SHA256',
  'SPAM_RULES_SHA256',
] as const;
export type StalwartVersion = Record<(typeof STALWART_VERSION_KEYS)[number], string>;

/**
 * infra/stalwart/VERSION : `CLÉ=valeur` par ligne, étiquettes et commits amont épinglés (D-59),
 * et règles antispam publiées (F24) : étiquette, commit des licences, empreintes de l'archive et
 * du JSON décompressé.
 */
export function parseStalwartVersion(text: string): StalwartVersion {
  const entries = new Map<string, string>();
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const match = /^([A-Z][A-Z0-9_]*)=(\S+)$/.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) {
      throw new Error(`infra/stalwart/VERSION : ligne invalide ${JSON.stringify(line)}`);
    }
    if (!(STALWART_VERSION_KEYS as readonly string[]).includes(match[1])) {
      throw new Error(`infra/stalwart/VERSION : clé inconnue ${match[1]}`);
    }
    entries.set(match[1], match[2]);
  }
  const version = {} as StalwartVersion;
  for (const key of STALWART_VERSION_KEYS) {
    const value = entries.get(key);
    const pattern = key.endsWith('_COMMIT')
      ? /^[0-9a-f]{40}$/
      : key.endsWith('_SHA256')
        ? /^[0-9a-f]{64}$/
        : /^v\d+\.\d+\.\d+$/;
    if (value === undefined || !pattern.test(value)) {
      throw new Error(`infra/stalwart/VERSION : ${key} absente ou invalide`);
    }
    version[key] = value;
  }
  return version;
}

function stalwartBuildArgs(): Record<string, string> {
  const version = parseStalwartVersion(
    readFileSync(join(ROOT, 'infra', 'stalwart', 'VERSION'), 'utf8'),
  );
  return {
    STALWART_COMMIT: version.STALWART_COMMIT,
    CLI_COMMIT: version.CLI_COMMIT,
    SPAM_RULES_TAG: version.SPAM_RULES_TAG,
    SPAM_RULES_COMMIT: version.SPAM_RULES_COMMIT,
    SPAM_RULES_GZ_SHA256: version.SPAM_RULES_GZ_SHA256,
  };
}

export const IMAGES: readonly ImageSpec[] = [
  {
    name: 'core',
    dockerfile: 'infra/docker/node-app.Dockerfile',
    buildArgs: { APP: 'core' },
    root: '/app',
  },
  {
    name: 'worker',
    dockerfile: 'infra/docker/node-app.Dockerfile',
    buildArgs: { APP: 'worker' },
    root: '/app',
  },
  {
    name: 'web',
    dockerfile: 'infra/docker/web.Dockerfile',
    // Rien de propre à une instance : la configuration est lue au démarrage (D-50).
    buildArgs: {},
    root: '/srv',
  },
  {
    name: 'stalwart',
    dockerfile: 'infra/docker/stalwart.Dockerfile',
    // Les sources viennent des commits amont épinglés : le dépôt n'est pas copié.
    get buildArgs() {
      return stalwartBuildArgs();
    },
    root: '/usr/local/bin',
    context: 'infra/stalwart',
    slow: true,
  },
];

export function localTag(name: ImageName): string {
  return `newgate-${name}:local`;
}

/** Images désignées en argument (toutes si aucun), erreur sur un nom inconnu. */
export function selectImages(names: readonly string[]): ImageSpec[] {
  if (names.length === 0) return IMAGES.filter((image) => image.slow !== true);
  return names.map((name) => {
    const spec = IMAGES.find((image) => image.name === name);
    if (spec === undefined) {
      throw new Error(
        `image inconnue : ${name} (connues : ${IMAGES.map((i) => i.name).join(', ')})`,
      );
    }
    return spec;
  });
}
