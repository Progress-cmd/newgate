// pnpm images:check [nom…] : contrôle les images locales construites par images:build.
import { spawnSync } from 'node:child_process';
import {
  type CheckResult,
  checkConfigErrorExit,
  checkForbiddenPaths,
  checkNonRoot,
} from './checks.ts';
import { type ImageSpec, localTag, selectImages } from './images.ts';

function docker(args: string[]): { status: number | null; output: string; stdout: string } {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 60_000 });
  return {
    status: result.status,
    stdout: result.stdout,
    output: `${result.stdout}${result.stderr}`,
  };
}

function commonChecks(image: ImageSpec): CheckResult[] {
  const tag = localTag(image.name);
  const user = docker(['inspect', '-f', '{{.Config.User}}', tag]);
  if (user.status !== 0) throw new Error(`image ${tag} absente : lancer pnpm images:build`);
  const listing = docker([
    'run',
    '--rm',
    '--network',
    'none',
    '--entrypoint',
    'find',
    tag,
    image.root,
  ]);
  return [checkNonRoot(user.stdout.trim()), checkForbiddenPaths(listing.stdout.split('\n'))];
}

function nodeAppChecks(image: ImageSpec): CheckResult[] {
  return [checkConfigErrorExit(docker(['run', '--rm', '--network', 'none', localTag(image.name)]))];
}

let failed = false;
for (const image of selectImages(process.argv.slice(2))) {
  const results = [...commonChecks(image), ...nodeAppChecks(image)];
  for (const result of results) {
    console.log(
      `${result.ok ? '✓' : '✗'} ${image.name} : ${result.name}${result.ok ? '' : ` — ${result.detail}`}`,
    );
    if (!result.ok) failed = true;
  }
}
process.exitCode = failed ? 1 : 0;
