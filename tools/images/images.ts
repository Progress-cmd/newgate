// Images construites depuis le dépôt (contexte : la racine, filtrée par .dockerignore).

export type ImageName = 'core' | 'worker' | 'web';

export interface ImageSpec {
  name: ImageName;
  dockerfile: string;
  buildArgs: Record<string, string>;
  /** Dossier dont le contenu est inspecté par `images:check` (chemins interdits). */
  root: string;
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
];

export function localTag(name: ImageName): string {
  return `newgate-${name}:local`;
}

/** Images désignées en argument (toutes si aucun), erreur sur un nom inconnu. */
export function selectImages(names: readonly string[]): ImageSpec[] {
  if (names.length === 0) return [...IMAGES];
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
