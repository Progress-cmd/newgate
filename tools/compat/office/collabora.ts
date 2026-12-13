// Collabora jetable pour les tests, avec les réglages du dépôt (tools/devstack/office.ts).
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { COLLABORA_IMAGE, collaboraParams, ensureProofKey } from '../../devstack/office.ts';

const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8' });

/** Port libre de la boucle locale, au moment de l'appel. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (address === null || typeof address === 'string') throw new Error('port introuvable');
  return address.port;
}

export interface TestCollabora {
  url: string;
  /** Tout ce que le conteneur a écrit, sortie d'erreur comprise. */
  logs(): string;
  stop(): void;
}

/**
 * Comme dans la pile de dev, Collabora est en réseau hôte et n'écoute que la boucle locale ; seul le
 * port change, pour ne gêner ni `pnpm dev:office` ni `pnpm dev:core`.
 */
export async function startTestCollabora(wopiUrl: string): Promise<TestCollabora> {
  const port = await freePort();
  const name = `newgate-office-test-${String(process.pid)}-${String(port)}`;
  const dir = mkdtempSync(join(tmpdir(), 'newgate-office-'));
  const key = join(dir, 'key', 'proof_key');
  ensureProofKey(key);
  const stop = () => {
    spawnSync('docker', ['rm', '-f', name]);
    rmSync(dir, { recursive: true, force: true });
  };
  const url = `http://127.0.0.1:${String(port)}`;
  const site = {
    ...{ appOrigin: 'https://newgate.localhost', publicHost: `127.0.0.1:${String(port)}` },
    ...{ wopiUrl, listen: 'loopback' as const },
  };
  try {
    docker([
      ...['run', '-d', '--name', name, '--network', 'host', '--read-only', '--cap-drop', 'ALL'],
      ...['--security-opt', 'no-new-privileges:true', '--pids-limit', '512', '--cpus', '4'],
      ...['--memory', '1536m', '--memory-swap', '1536m', '--tmpfs', '/tmp:uid=1001,gid=1001'],
      ...['--tmpfs', '/opt/cool/child-roots:exec,uid=1001,gid=1001'],
      ...['--tmpfs', '/opt/cool/cache:uid=1001,gid=1001'],
      ...['-v', `${key}:/etc/coolwsd/proof_key:ro`, COLLABORA_IMAGE],
      ...[...collaboraParams(site), `--port=${String(port)}`],
    ]);
    const logs = () => {
      const { status, stdout, stderr } = spawnSync('docker', ['logs', name], {
        ...{ encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
      });
      if (status !== 0) throw new Error(`journal de Collabora illisible : ${stderr}`);
      return stdout + stderr;
    };
    for (let tries = 0; ; tries++) {
      const ready = await fetch(`${url}/hosting/discovery`).then(
        async (response) => {
          await response.body?.cancel();
          return response.ok;
        },
        () => false,
      );
      if (ready) return { url, logs, stop };
      if (tries > 120) throw new Error(`Collabora ne répond pas :\n${logs()}`);
      await delay(500);
    }
  } catch (error) {
    stop();
    throw error;
  }
}
