// Publication des images (D-41) : étiquettes, poussée, SBOM, signature et attestation sans clé.
// Fonctions pures : elles produisent les commandes, publish.ts les exécute.
import { IMAGES, type ImageName, localTag } from '../images/images.ts';

const SYFT_IMAGE =
  'anchore/syft:v1.57.2@sha256:e97e20b6e6d1699c60296b66ab337941724f9bd06ac279d893eda89601fc4b2a';
export const COSIGN_IMAGE =
  'ghcr.io/sigstore/cosign/cosign:v3.1.6@sha256:7d08ec40d6f6fd9ced81a498c367ee6d4dd90d73218f58a791f78661bdbef769';

const REPOSITORY = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const COMMIT = /^[0-9a-f]{40}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

export interface ImageTarget {
  image: ImageName;
  /** Dépôt de l'image dans le registre, sans étiquette : ghcr.io/<propriétaire>/newgate-<image>. */
  repo: string;
  tags: string[];
}

export interface ReleaseCommand {
  step: 'sbom' | 'sign' | 'attest';
  /** Arguments de `docker` (les outils tournent en conteneurs épinglés). */
  args: string[];
}

export function releaseTargets(input: {
  repository: string;
  sha: string;
  registry?: string;
  /** Images à publier ; défaut : toutes sauf les constructions longues (Stalwart). */
  images?: readonly ImageName[];
}): ImageTarget[] {
  if (!REPOSITORY.test(input.repository)) {
    throw new Error(`dépôt invalide : ${JSON.stringify(input.repository)}`);
  }
  if (!COMMIT.test(input.sha)) throw new Error(`commit invalide : ${JSON.stringify(input.sha)}`);
  const owner = input.repository.split('/')[0]?.toLowerCase() ?? '';
  const selected = IMAGES.filter((image) =>
    input.images === undefined ? image.slow !== true : input.images.includes(image.name),
  );
  return selected.map(({ name }) => {
    const repo = `${input.registry ?? 'ghcr.io'}/${owner}/newgate-${name}`;
    return { image: name, repo, tags: [`${repo}:sha-${input.sha}`, `${repo}:main`] };
  });
}

export function pushCommands(target: ImageTarget): string[][] {
  return [
    ...target.tags.map((tag) => ['docker', 'tag', localTag(target.image), tag]),
    ...target.tags.map((tag) => ['docker', 'push', tag]),
  ];
}

/** Rejoue `action` après chaque délai (en secondes) tant qu'elle échoue ; la dernière erreur remonte. */
export function withRetries(
  action: () => void,
  delays: readonly number[],
  wait: (seconds: number) => void,
): void {
  for (const seconds of delays) {
    try {
      action();
      return;
    } catch {
      wait(seconds);
    }
  }
  action();
}

/** Empreinte poussée pour `repo`, lue dans `RepoDigests` de `docker inspect`. */
export function digestFor(repoDigests: readonly string[], repo: string): string {
  for (const entry of repoDigests) {
    const [name, digest] = entry.split('@');
    if (name === repo && digest !== undefined && DIGEST.test(digest)) return digest;
  }
  throw new Error(`empreinte introuvable pour ${repo}`);
}

/**
 * SBOM, signature puis attestation de l'image désignée par son empreinte (jamais une étiquette,
 * qui peut être déplacée). cosign obtient son identité du jeton OIDC de GitHub Actions :
 * les variables sont transmises par leur nom, leur valeur ne figure pas dans la commande.
 */
export function attestCommands(
  target: ImageTarget,
  digest: string,
  paths: { dockerConfig: string; sbomDir: string; user: string },
): ReleaseCommand[] {
  if (!DIGEST.test(digest)) throw new Error(`empreinte invalide : ${JSON.stringify(digest)}`);
  const ref = `${target.repo}@${digest}`;
  const sbom = `/sbom/${target.image}.cdx.json`;
  if (!/^[0-9]+:[0-9]+$/.test(paths.user)) throw new Error(`utilisateur invalide : ${paths.user}`);
  // Même utilisateur que l'hôte : la configuration Docker (identifiants du registre) n'est lisible
  // que par lui. --mount échoue si le fichier manque (-v créerait un dossier à sa place).
  // /tmp en mémoire : HOME et les fichiers temporaires des outils (images sans dossier inscriptible).
  const registryAuth = [
    '-u',
    paths.user,
    '--tmpfs',
    '/tmp:mode=1777',
    '-e',
    'HOME=/tmp',
    '-e',
    'DOCKER_CONFIG=/config',
    '--mount',
    `type=bind,source=${paths.dockerConfig},target=/config/config.json,readonly`,
  ];
  const oidc = ['-e', 'ACTIONS_ID_TOKEN_REQUEST_URL', '-e', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN'];
  return [
    {
      step: 'sbom',
      args: ['run', '--rm', ...registryAuth, SYFT_IMAGE, `registry:${ref}`, '-o', 'cyclonedx-json'],
    },
    {
      step: 'sign',
      args: ['run', '--rm', ...registryAuth, ...oidc, COSIGN_IMAGE, 'sign', '--yes', ref],
    },
    {
      step: 'attest',
      args: [
        'run',
        '--rm',
        ...registryAuth,
        ...oidc,
        '--mount',
        `type=bind,source=${paths.sbomDir},target=/sbom,readonly`,
        COSIGN_IMAGE,
        'attest',
        '--yes',
        '--type',
        'cyclonedx',
        '--predicate',
        sbom,
        ref,
      ],
    },
  ];
}
