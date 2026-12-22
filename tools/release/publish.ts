// pnpm images:publish : pousse les images construites par images:build, puis produit leur SBOM,
// les signe et atteste le SBOM (cosign sans clé). Lancé par la CI sur main (D-41) ;
// lit GITHUB_REPOSITORY et GITHUB_SHA. NEWGATE_RELEASE_SKIP_SIGNING=1 : sans signature (essai local).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { localTag, selectImages } from '../images/images.ts';
import { attestCommands, digestFor, pushCommands, releaseTargets } from './plan.ts';

// `verbose` : la sortie standard est affichée au lieu d'être capturée (docker push dit là quelle couche pose problème).
function run(args: readonly string[], verbose = false): string {
  const [program, ...rest] = args;
  const result = spawnSync(program ?? '', rest, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', verbose ? 'inherit' : 'pipe', 'inherit'],
  });
  if (result.status !== 0) throw new Error(`échec : ${args.slice(0, 3).join(' ')} …`);
  return result.stdout ?? '';
}

const env = process.env;
// pnpm images:publish [nom…] : par défaut, toutes les images sauf les constructions longues.
const targets = releaseTargets({
  repository: env.GITHUB_REPOSITORY ?? '',
  sha: env.GITHUB_SHA ?? '',
  images: selectImages(process.argv.slice(2)).map((image) => image.name),
  ...(env.NEWGATE_RELEASE_REGISTRY === undefined ? {} : { registry: env.NEWGATE_RELEASE_REGISTRY }),
});
const paths = {
  dockerConfig: join(env.DOCKER_CONFIG ?? join(homedir(), '.docker'), 'config.json'),
  sbomDir: mkdtempSync(join(tmpdir(), 'newgate-sbom-')),
  user: `${String(process.getuid?.() ?? 0)}:${String(process.getgid?.() ?? 0)}`,
};
if (!statSync(paths.dockerConfig, { throwIfNoEntry: false })?.isFile()) {
  throw new Error(
    `${paths.dockerConfig} absent : se connecter au registre (docker login) avant la publication`,
  );
}
const skipSigning = env.NEWGATE_RELEASE_SKIP_SIGNING === '1';

for (const target of targets) {
  for (const command of pushCommands(target)) run(command, true);
  const repoDigests = JSON.parse(
    run(['docker', 'inspect', '--format', '{{json .RepoDigests}}', localTag(target.image)]),
  ) as string[];
  const digest = digestFor(repoDigests, target.repo);
  for (const command of attestCommands(target, digest, paths)) {
    if (command.step !== 'sbom' && skipSigning) continue;
    const output = run(['docker', ...command.args]);
    if (command.step === 'sbom')
      writeFileSync(join(paths.sbomDir, `${target.image}.cdx.json`), output);
  }
  console.log(`${target.repo}@${digest}${skipSigning ? ' (non signée)' : ' signée, SBOM attesté'}`);
}
