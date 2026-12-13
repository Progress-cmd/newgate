// Validateur WOPI de Microsoft dans son conteneur. C'est du code téléchargé : il n'a aucun réseau, et
// ne joint que `core` de test, par un relais qui partage sa boucle locale et un socket Unix.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Même image que les apps (infra/docker/node-app.Dockerfile). */
const RELAY_IMAGE =
  'node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54';

/** Adresse de core vue du validateur : celle du relais, dans leur boucle locale commune. */
export const VALIDATOR_WOPI_URL = 'http://127.0.0.1:3000';

const RELAY = `
const net = require('node:net');
net.createServer((client) => {
  const core = net.connect('/relay/core.sock');
  client.pipe(core).pipe(client);
  for (const [a, b] of [[client, core], [core, client]]) a.on('error', () => b.destroy());
}).listen(3000, '127.0.0.1', () => console.log('ready'));
`;

const HARDENING = [
  ...['--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true'],
  ...['--pids-limit', '128', '--cpus', '2', '--tmpfs', '/tmp'],
];

export interface ValidatorResult {
  group: string;
  name: string;
  status: 'Pass' | 'Fail' | 'Skipped';
  message: string;
  errors: string[];
  /** Nom de chaque demande, suivi du code reçu. */
  requests: string[];
}

/** Construit l'image, si besoin. La première fois : SDK .NET et sources téléchargés. */
export function buildValidator(): string {
  const tag = 'newgate-wopi-validator:test';
  const context = join(import.meta.dirname, 'validator');
  execFileSync('docker', ['build', '--progress=plain', '-t', tag, context], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  return tag;
}

export async function runValidator(opts: {
  image: string;
  coreUrl: string;
  wopiSrc: string;
  token: string;
  tokenTtl: number;
  key: string;
  oldKey: string;
}): Promise<ValidatorResult[]> {
  const { image, coreUrl, ...input } = opts;
  const { hostname, port } = new URL(coreUrl);
  const dir = mkdtempSync(join(tmpdir(), 'newgate-wopi-'));
  chmodSync(dir, 0o755);
  const socket = join(dir, 'core.sock');
  const relay = createServer((client) => {
    const core = connect(Number(port), hostname);
    client.pipe(core).pipe(client);
    client.on('error', () => core.destroy());
    core.on('error', () => client.destroy());
  });
  const name = `newgate-wopi-relay-${String(process.pid)}`;
  try {
    await new Promise<void>((resolve) => relay.listen(socket, resolve));
    chmodSync(socket, 0o666);
    execFileSync('docker', [
      ...['run', '-d', '--name', name, '--network', 'none', ...HARDENING, '--memory', '128m'],
      ...['--user', '1000:1000', '-v', `${dir}:/relay:ro`, RELAY_IMAGE, 'node', '-e', RELAY],
    ]);
    for (let tries = 0; !spawnSync('docker', ['logs', name]).stdout.includes('ready'); tries++) {
      if (tries > 50) throw new Error('relais du validateur muet');
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const child = spawn(
      'docker',
      [
        ...['run', '--rm', '-i', '--network', `container:${name}`, ...HARDENING],
        ...['--memory', '512m', '--memory-swap', '512m', image],
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (err += chunk));
    child.stdin.end(JSON.stringify(input));
    const code = await new Promise((resolve) => child.once('close', resolve));
    if (code !== 0) throw new Error(`validateur arrêté (${String(code)}) : ${err.slice(0, 4000)}`);
    return out
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as ValidatorResult);
  } finally {
    spawnSync('docker', ['rm', '-f', name]);
    relay.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
