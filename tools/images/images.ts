// Images construites depuis le dépôt (contexte : la racine, filtrée par .dockerignore).

export type ImageName = 'core' | 'worker' | 'web';

export interface ImageSpec {
  name: ImageName;
  dockerfile: string;
  buildArgs: Record<string, string>;
  /** Dossier dont le contenu est inspecté par `images:check` (chemins interdits). */
  root: string;
}

/**
 * Arguments de construction de l'image web : émetteur OIDC et URL du dépôt (AGPL §13).
 * Défauts : ceux de la pile de dev ; la CI fixe NEWGATE_SOURCE_URL.
 */
export function webBuildArgs(env: Readonly<Record<string, string | undefined>> = process.env) {
  return {
    VITE_OIDC_ISSUER:
      env.NEWGATE_WEB_OIDC_ISSUER ?? 'https://auth.newgate.localhost/realms/newgate',
    VITE_NEWGATE_SOURCE_URL: env.NEWGATE_SOURCE_URL ?? '',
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
    buildArgs: webBuildArgs(),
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
