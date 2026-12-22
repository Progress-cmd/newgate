// pnpm dev:worker:up : démarre le worker en arrière-plan (CI : le job e2e, dont antivirus.e2e.ts attend le verdict
// de l'antivirus) et rend la main quand il a journalisé son démarrage. Journal : worker.log à la racine ; en cas
// d'échec ou de délai, il est affiché et la commande échoue.
import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './dev-env.ts';

const LOG = join(ROOT, 'worker.log');
const READY = 'worker démarré';
const WAIT_MS = 90_000;

const out = openSync(LOG, 'w');
const child = spawn(
  'pnpm',
  ['exec', 'tsx', join(ROOT, 'tools', 'devstack', 'run-app.ts'), 'worker', '--once'],
  {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', out, out],
  },
);
closeSync(out);
const state = { exited: false };
child.on('exit', () => {
  state.exited = true;
});
child.unref();

const deadline = Date.now() + WAIT_MS;
while (Date.now() < deadline && !state.exited) {
  if (readFileSync(LOG, 'utf8').includes(READY)) {
    console.log('worker: démarré');
    process.exit(0);
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
}
console.error(readFileSync(LOG, 'utf8'));
console.error(state.exited ? 'worker: arrêté au démarrage' : 'worker: démarrage trop long');
child.kill();
process.exit(1);
