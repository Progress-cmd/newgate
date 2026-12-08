// pnpm images:build [nom…] : construit les images localement (étiquette newgate-<nom>:local).
import { spawnSync } from 'node:child_process';
import { ROOT } from '../devstack/dev-env.ts';
import { localTag, selectImages } from './images.ts';

for (const image of selectImages(process.argv.slice(2))) {
  const args = ['build', '-f', image.dockerfile, '-t', localTag(image.name)];
  for (const [key, value] of Object.entries(image.buildArgs))
    args.push('--build-arg', `${key}=${value}`);
  console.log(`→ ${localTag(image.name)}`);
  const result = spawnSync('docker', [...args, image.context ?? '.'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    console.error(`échec de la construction de ${image.name}`);
    process.exit(1);
  }
}
