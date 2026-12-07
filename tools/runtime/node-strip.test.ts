// Les images lancent `node apps/<app>/src/main.ts` sans tsx : tout le graphe d'imports
// doit passer l'effacement natif des types de Node.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from '../devstack/dev-env.ts';

// Démarrage à froid d'un processus Node qui charge tout le graphe : plusieurs secondes sur un
// exécuteur de CI (le délai par défaut de Vitest, 5 s, ne suffit pas).
const STARTUP_TIMEOUT_MS = 30_000;

function runEntrypoint(app: 'core' | 'worker'): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [join(ROOT, 'apps', app, 'src', 'main.ts')], {
    cwd: ROOT,
    env: { PATH: process.env.PATH ?? '' },
    encoding: 'utf8',
    timeout: STARTUP_TIMEOUT_MS - 5_000,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe.each(['core', 'worker'] as const)('%s entrypoint under node type stripping', (app) => {
  it(
    'loads every module and stops on the missing configuration',
    { timeout: STARTUP_TIMEOUT_MS },
    () => {
      const { status, output } = runEntrypoint(app);
      expect(output).not.toContain('ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX');
      expect(output).not.toContain('does not provide an export named');
      expect(status).toBe(1);
      const lines = output
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as { msg?: string });
      expect(lines.map((line) => line.msg)).toContain('configuration invalide');
    },
  );
});
