// pnpm dev:core | dev:worker : lance l'app en mode watch avec l'environnement de la pile de dev.
// Option --once : sans rechargement (serveur des tests E2E).
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { devAppEnv, ROOT } from './dev-env.ts';

const app = process.argv[2];
if (app !== 'core' && app !== 'worker') {
  console.error('usage : run-app.ts core|worker');
  process.exit(2);
}

const watch = process.argv.includes('--once') ? [] : ['watch'];
const child = spawn('pnpm', ['exec', 'tsx', ...watch, join(ROOT, 'apps', app, 'src', 'main.ts')], {
  cwd: ROOT,
  stdio: 'inherit',
  // L'environnement de la pile est un défaut : une variable déjà définie l'emporte.
  env: { ...devAppEnv(), ...process.env },
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal === null ? 1 : 0);
});
