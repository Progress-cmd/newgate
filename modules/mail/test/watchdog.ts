// Garde de durée. Turbo n'écrit le journal d'un paquet qu'à sa fin : le 2026-12-24, ces essais se sont bloqués et la
// CI s'est arrêtée à ses 30 minutes sans dire où. Ici, le paquet échoue avant, avec la liste des essais finis.
import { spawnSync } from 'node:child_process';

/** Environ 5 minutes en CI d'ordinaire. */
const MAX_MINUTES = 12;

export default function watchdog(): () => void {
  const timer = setTimeout(() => {
    const docker = ['ps', '--format', '{{.Image}} {{.Status}}'];
    const { stdout } = spawnSync('docker', docker, { encoding: 'utf8', timeout: 10_000 });
    console.error(
      `Essais bloqués : pas finis après ${String(MAX_MINUTES)} minutes. Le premier essai absent de la liste ci-dessus ` +
        `est en cause. Conteneurs :\n${stdout}`,
    );
    process.exit(1);
  }, MAX_MINUTES * 60_000);
  return () => {
    clearTimeout(timer);
  };
}
