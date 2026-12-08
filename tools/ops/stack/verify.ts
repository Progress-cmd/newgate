// Vérification des images d'un commit avant tout rendu (D-53) : l'étiquette sha-<commit> de chaque
// image est résolue en empreinte, puis cosign vérifie la signature et l'attestation SBOM de cette
// empreinte, émises par le workflow CI de la branche main du dépôt newgate. Une seule erreur arrête tout.
import { COSIGN_IMAGE } from '../../release/plan.ts';
import type { Instance } from '../instance.ts';
import type { NewgateImage } from './render.ts';

export type CommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<{ code: number; stdout: string; stderr: string }>;

export const OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const IMAGES: readonly NewgateImage[] = ['core', 'worker', 'web'];
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;

/** Lettres sans casse ([pP]…) : GHCR exige des minuscules, l'identité garde la casse du compte. */
const caseless = (text: string) =>
  text.replace(/[a-z]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`).replace(/[.-]/g, '\\$&');

/**
 * Identité attendue du certificat : un workflow (ci.yml par défaut, stalwart.yml pour l'image
 * Stalwart) de la branche main du dépôt newgate du propriétaire.
 */
export function identityPattern(
  owner: string,
  workflow: 'ci.yml' | 'stalwart.yml' = 'ci.yml',
): string {
  const file = workflow.replaceAll('.', '\\.');
  return `^https://github\\.com/${caseless(owner)}/newgate/\\.github/workflows/${file}@refs/heads/main$`;
}

export async function verifyImages(opts: {
  instance: Instance;
  commit: string;
  runner: CommandRunner;
}): Promise<Record<NewgateImage, string>> {
  if (!COMMIT.test(opts.commit)) throw new Error('commit : SHA-1 complet (40 caractères) attendu');
  const { registry, owner } = opts.instance.images;
  // Identité du workflow, et signature liée au commit poussé sur main : une étiquette déplacée vers
  // une image plus ancienne, signée elle aussi, est refusée (pas de retour en arrière).
  const identity = [
    '--certificate-identity-regexp',
    identityPattern(owner),
    '--certificate-oidc-issuer',
    OIDC_ISSUER,
    '--certificate-github-workflow-sha',
    opts.commit,
    '--certificate-github-workflow-trigger',
    'push',
    '--certificate-github-workflow-ref',
    'refs/heads/main',
  ];
  const digests: Partial<Record<NewgateImage, string>> = {};
  for (const name of IMAGES) {
    const repo = `${registry}/${owner}/newgate-${name}`;
    const tag = `${repo}:sha-${opts.commit}`;
    const inspected = await opts.runner('docker', [
      'buildx',
      'imagetools',
      'inspect',
      tag,
      '--format',
      '{{json .Manifest.Digest}}',
    ]);
    const digest = inspected.code === 0 ? (JSON.parse(inspected.stdout || '""') as unknown) : null;
    if (typeof digest !== 'string' || !DIGEST.test(digest)) {
      throw new Error(`newgate-${name} : l'étiquette sha-${opts.commit} ne donne pas d'empreinte`);
    }
    const ref = `${repo}@${digest}`;
    const cosign = (args: string[]) =>
      opts.runner('docker', ['run', '--rm', COSIGN_IMAGE, ...args, ref, ...identity]);
    if ((await cosign(['verify'])).code !== 0) {
      throw new Error(`newgate-${name} : signature cosign refusée`);
    }
    if ((await cosign(['verify-attestation', '--type', 'cyclonedx'])).code !== 0) {
      throw new Error(`newgate-${name} : attestation SBOM refusée`);
    }
    digests[name] = digest;
  }
  return digests as Record<NewgateImage, string>;
}
