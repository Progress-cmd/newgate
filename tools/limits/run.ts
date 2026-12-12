// tsx tools/limits/run.ts '<commande>' [arguments] : lance une commande lourde sous plafond de CPU et de
// mémoire (docs/dev/environnement.md). Sans effet en CI, ni dans une commande déjà plafonnée. Les
// conteneurs échappent à ce plafond : ils ont le leur (CONTAINER_QUOTA de @newgate/testing).
import { spawnSync } from 'node:child_process';
import { availableParallelism, freemem } from 'node:os';
import { limitedCommand, limitsFor } from './limits.ts';

const [script, ...extraArgs] = process.argv.slice(2);
if (!script) {
  console.error("usage : tsx tools/limits/run.ts '<commande>' [arguments]");
  process.exit(2);
}

const unlimited = Boolean(process.env.CI) || process.env.NEWGATE_LIMITED === '1';
let command = { file: 'sh', args: ['-c', `${script} "$@"`, 'sh', ...extraArgs], env: {} };
if (!unlimited) {
  const limits = limitsFor({
    cores: availableParallelism(),
    availableMb: Math.floor(freemem() / 1024 / 1024),
  });
  const systemd =
    spawnSync('systemd-run', ['--user', '--scope', '--quiet', 'true'], { stdio: 'ignore' })
      .status === 0;
  command = limitedCommand(script, extraArgs, limits, systemd);
  console.error(
    systemd
      ? `limites : ${String(limits.cpuQuotaPercent / 100)} processeurs, ${String(limits.memoryMb)} Mo, ${String(limits.packages)} × ${String(limits.workers)} processus de test`
      : `limites : systemd absent, seul le parallélisme est borné (${String(limits.packages)} × ${String(limits.workers)})`,
  );
}

const result = spawnSync(command.file, command.args, {
  stdio: 'inherit',
  env: { ...process.env, ...command.env },
});
if (result.error) throw result.error;
if (result.signal) {
  console.error(
    `commande interrompue (${result.signal}) : mémoire dépassée, si personne ne l'a arrêtée`,
  );
}
process.exit(result.status ?? 1);
