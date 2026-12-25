// mail-host.sh et mail-cert.mjs (D-82) : certificat exporté du stockage ACME de Traefik, pare-feu et
// unités systemd, avec docker, nft et systemctl factices.
import { spawn, spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:tls';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseInstance } from '../instance.ts';
import { exampleMailInstance } from './fixtures.ts';
import { loadTemplates, renderStack } from './render.ts';

const CERT_SCRIPT = join(import.meta.dirname, '../../../infra/stack/mail-cert.mjs');
const HOSTS = ['newgate-mail.example.org', 'newgate-dav.example.org'];

interface Pair {
  cert: string;
  key: string;
}
/** Certificat auto-signé pour `names`, valable `days` jours. */
function certificate(names: string[], days: number): Pair {
  const dir = mkdtempSync(join(tmpdir(), 'ng-cert-'));
  const result = spawnSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
      ...['-keyout', 'k.pem', '-out', 'c.pem', '-days', String(days), '-subj', '/CN=test'],
      ...['-addext', `subjectAltName=${names.map((n) => `DNS:${n}`).join(',')}`],
    ],
    { cwd: dir, encoding: 'utf8' },
  );
  if (result.status !== 0) throw new Error(result.stderr);
  return {
    cert: readFileSync(join(dir, 'c.pem'), 'utf8'),
    key: readFileSync(join(dir, 'k.pem'), 'utf8'),
  };
}
const base64 = (text: string) => Buffer.from(text).toString('base64');
const acme = (...pairs: Pair[]) =>
  JSON.stringify({
    autre: { Account: { PrivateKey: 'dev-compte-acme' }, Certificates: null },
    dns: {
      Certificates: pairs.map(({ cert, key }) => ({
        domain: { main: 'example.org' },
        certificate: base64(cert),
        key: base64(key),
        Store: 'default',
      })),
    },
  });

let wildcard: Pair;
let renewed: Pair;
let shortLived: Pair;
let other: Pair;
beforeAll(() => {
  wildcard = certificate(['*.example.org'], 60);
  renewed = certificate(['*.example.org'], 90);
  shortLived = certificate(['*.example.org'], 5);
  other = certificate(['newgate-dav.example.org'], 300);
});

describe('mail-cert.mjs extract', () => {
  const extract = (input: string) =>
    spawnSync(process.execPath, [CERT_SCRIPT, 'extract', ...HOSTS], { input, encoding: 'utf8' });

  it('gives the longest-lived certificate that covers every host, with its key', () => {
    const result = extract(acme(wildcard, other, renewed));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(`${renewed.cert.trim()}\n${renewed.key.trim()}\n`);
  });

  it('refuses a key that does not match, and names the hosts without any content', () => {
    const result = extract(acme({ cert: wildcard.cert, key: renewed.key }, other));
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(HOSTS.join(' et '));
    expect(result.stderr).not.toContain('dev-compte-acme');
  });

  it('refuses an unreadable store without echoing it', () => {
    const result = extract('dev-compte-acme {');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/illisible/);
    expect(result.stderr).not.toContain('dev-compte-acme');
  });
});

describe('mail-cert.mjs probe', () => {
  async function probe(served: Pair, expected: Pair) {
    const server = createServer({ cert: served.cert, key: served.key });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? String(address.port) : '0';
    try {
      return await new Promise<{ status: number | null; stderr: string }>((resolve) => {
        const child = spawn(process.execPath, [CERT_SCRIPT, 'probe', '10'], {
          env: { ...process.env, PORT: port },
        });
        let stderr = '';
        child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
        child.on('close', (status) => {
          resolve({ status, stderr });
        });
        child.stdin.end(expected.cert);
      });
    } finally {
      server.close();
    }
  }

  it('accepts the exported certificate when Stalwart serves it', async () => {
    expect((await probe(wildcard, wildcard)).status).toBe(0);
  });

  it('fails when Stalwart still serves the previous one', async () => {
    const result = await probe(wildcard, renewed);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain('ne sert pas');
  });

  it('fails ten days before the expiry, since Traefik should have renewed it', async () => {
    const result = await probe(shortLived, shortLived);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('expire');
  });
});

// docker factice : `run` lance la commande du conteneur avec le node de la machine, telle que le script
// l'écrit ; la sonde suit FAKE_PROBE.
const FAKE_DOCKER = `#!/bin/sh
case "$*" in
  *"mail-cert.mjs probe 10") echo "docker run probe" >>"$FAKE_LOG"; cat >/dev/null
    if [ -n "\${FAKE_PROBE_FIRST:-}" ] && [ ! -e "$FAKE_LOG.probed" ]; then touch "$FAKE_LOG.probed"; exit "$FAKE_PROBE_FIRST"; fi
    exit "\${FAKE_PROBE:-0}" ;;
  "run "*) echo "docker $*" | head -n 1 >>"$FAKE_LOG" ;;
  *) echo "docker $*" >>"$FAKE_LOG" ;;
esac
case "$*" in
  "run "*)
    while [ "$1" != --input-type=module ]; do shift; done
    exec "$REAL_NODE" "$@" ;;
  "compose ps -q stalwart") [ "\${FAKE_STALWART:-up}" = up ] && echo c1 ;;
  "compose ps -aq core") case "\${FAKE_CORE:-up}" in up) echo c2 ;; error) exit 1 ;; esac ;;
  *"admin mail-space "*) exit "\${FAKE_SPACE:-0}" ;;
esac
exit 0
`;
const recorder = (name: string) =>
  `#!/bin/sh\necho "${name} $*" >>"$FAKE_LOG"\ncase "$*" in *"\${FAKE_FAIL:-@}"*) exit 1 ;; esac\nexit 0\n`;

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'ng-host-'));
  const stack = join(root, 'stacks', 'newgate');
  const secrets = join(root, 'secrets');
  const bin = join(root, 'bin');
  const units = join(root, 'units');
  for (const dir of [stack, secrets, bin, units]) mkdirSync(dir, { recursive: true });
  const acmeFile = join(root, 'acme.json');
  const example = exampleMailInstance({ domains: { primary: 'example.org' } });
  const files = renderStack(
    parseInstance({
      ...example,
      traefik: { ...(example.traefik as object), acmeFile },
      paths: { data: join(root, 'data'), secretsDir: secrets },
    }),
    {
      commit: '0123456789abcdef0123456789abcdef01234567',
      digests: { core: 'sha256:a', worker: 'sha256:b', web: 'sha256:c', stalwart: 'sha256:d' },
    },
    '2026-12-12',
    loadTemplates(),
  );
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(stack, name), content, { mode: name.endsWith('.sh') ? 0o755 : 0o644 });
  }
  for (const [name, content] of [
    ['docker', FAKE_DOCKER],
    ['nft', recorder('nft')],
    ['systemctl', recorder('systemctl')],
  ] as const) {
    writeFileSync(join(bin, name), content, { mode: 0o755 });
  }
  const log = join(root, 'calls.log');
  const run = (args: string[], env: Record<string, string> = {}) => {
    writeFileSync(log, '');
    const result = spawnSync('sh', [join(stack, 'mail-host.sh'), ...args], {
      encoding: 'utf8',
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        FAKE_LOG: log,
        REAL_NODE: process.execPath,
        NEWGATE_HOST_SKIP_ROOT: '1',
        NEWGATE_UNIT_DIR: units,
        ...env,
      },
    });
    return { ...result, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) };
  };
  return { acmeFile, tls: join(secrets, 'newgate-stalwart-tls'), stack, units, run };
}

describe('mail-host.sh cert', () => {
  it('exports the certificate and restarts Stalwart only when it changed', () => {
    const host = setup();
    writeFileSync(host.acmeFile, acme(wildcard));
    const first = host.run(['cert']);
    expect(first.status, first.stderr).toBe(0);
    expect(readFileSync(join(host.tls, 'tls.crt'), 'utf8').trim()).toBe(wildcard.cert.trim());
    expect(readFileSync(join(host.tls, 'tls.key'), 'utf8').trim()).toBe(wildcard.key.trim());
    expect(first.calls).toContain('docker compose restart stalwart');

    const again = host.run(['cert']);
    expect(again.status).toBe(0);
    expect(again.calls).not.toContain('docker compose restart stalwart');
    expect(again.calls).toContain('docker run probe');

    writeFileSync(host.acmeFile, acme(wildcard, renewed));
    expect(host.run(['cert']).calls).toContain('docker compose restart stalwart');
    const now = new X509Certificate(readFileSync(join(host.tls, 'tls.crt')));
    expect(now.fingerprint256).toBe(new X509Certificate(renewed.cert).fingerprint256);
  });

  it('keeps the previous certificate when the store has none, and says it', () => {
    const host = setup();
    writeFileSync(host.acmeFile, acme(wildcard));
    host.run(['cert']);
    writeFileSync(host.acmeFile, acme(other));
    const result = host.run(['cert']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('aucun certificat valable');
    expect(readFileSync(join(host.tls, 'tls.crt'), 'utf8').trim()).toBe(wildcard.cert.trim());
    expect(result.calls).not.toContain('docker compose restart stalwart');
  });

  it('only writes the files before the first deployment', () => {
    const host = setup();
    writeFileSync(host.acmeFile, acme(wildcard));
    const result = host.run(['cert'], { FAKE_STALWART: 'down' });
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(host.tls, 'tls.key'))).toBe(true);
    expect(result.calls.some((c) => c.includes('restart') || c.endsWith('probe'))).toBe(false);
  });

  it('exports without touching a running Stalwart, which may not serve mail yet', () => {
    const host = setup();
    writeFileSync(host.acmeFile, acme(wildcard));
    const result = host.run(['export'], { FAKE_PROBE: '1' });
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(host.tls, 'tls.crt'))).toBe(true);
    expect(result.calls.filter((c) => !c.startsWith('docker run'))).toEqual([]);
  });

  it('reads the store in a container without network, and never shows a key', () => {
    const host = setup();
    writeFileSync(host.acmeFile, acme(wildcard));
    const result = host.run(['cert']);
    const extract = result.calls.find((c) => c.startsWith('docker run'));
    for (const option of ['--network none', '--read-only', '--cap-drop ALL', 'newgate-core:sha-']) {
      expect(extract).toContain(option);
    }
    expect(result.stdout + result.stderr).not.toContain('PRIVATE KEY');
  });

  it('fails when the probe fails, so that systemd reports it', () => {
    const host = setup();
    writeFileSync(host.acmeFile, acme(wildcard));
    expect(host.run(['cert'], { FAKE_PROBE: '1' }).status).toBe(1);
  });

  it('keeps the key from everyone but Stalwart', () => {
    const script = readFileSync(join(setup().stack, 'mail-host.sh'), 'utf8');
    expect(script).toContain('chown 2000:2000');
    const host = setup();
    writeFileSync(host.acmeFile, acme(wildcard));
    // Sans root, le propriétaire ne peut pas être celui de Stalwart : mode élargi, en répétition seule.
    host.run(['cert']);
    expect(statSync(host.tls).mode & 0o777).toBe(0o755);
  });
});

describe('mail-host.sh install, firewall and check', () => {
  it('loads the firewall before Docker and maintains both twice a day', () => {
    const host = setup();
    writeFileSync(host.acmeFile, acme(wildcard));
    const result = host.run(['install']);
    expect(result.status, result.stderr).toBe(0);
    const unit = (name: string) => readFileSync(join(host.units, name), 'utf8');
    expect(unit('newgate-mail-firewall.service')).toMatch(/^Before=docker\.service$/m);
    expect(unit('newgate-mail-firewall.service')).toContain(
      `ExecStart=${host.stack}/mail-host.sh firewall`,
    );
    expect(unit('newgate-mail-maintain.service')).toContain(
      `ExecStart=${host.stack}/mail-host.sh maintain`,
    );
    expect(unit('newgate-mail-maintain.timer')).toMatch(/^Persistent=true$/m);
    expect(result.calls).toContain(`nft -f ${host.stack}/mail-firewall.nft`);
    expect(result.calls).toContain('systemctl daemon-reload');
    expect(result.calls).toContain(
      'systemctl enable --now newgate-mail-firewall.service newgate-mail-maintain.timer',
    );
  });

  it('restarts Stalwart once when it still serves the previous certificate', () => {
    const host = setup();
    writeFileSync(host.acmeFile, acme(wildcard));
    expect(host.run(['export']).status).toBe(0);
    // Fichiers déjà à jour, donc rien de « changé » : un déploiement coupé après l'export.
    const restarts = (calls: string[]) =>
      calls.filter((call) => call === 'docker compose restart stalwart').length;
    const repaired = host.run(['cert'], { FAKE_PROBE_FIRST: '3' });
    expect(repaired.status, repaired.stderr).toBe(0);
    expect(restarts(repaired.calls)).toBe(1);
    // Un certificat près de sa fin ne se répare pas en redémarrant.
    const expiring = setup();
    writeFileSync(expiring.acmeFile, acme(wildcard));
    expiring.run(['export']);
    const result = expiring.run(['cert'], { FAKE_PROBE: '1' });
    expect(result.status).toBe(1);
    expect(restarts(result.calls)).toBe(0);
  });

  it('never lets the private key reach the logs of Docker', () => {
    const host = setup();
    writeFileSync(host.acmeFile, acme(wildcard));
    const { calls } = host.run(['export']);
    expect(calls.find((call) => call.startsWith('docker run '))).toContain('--log-driver none');
  });

  it('reloads the rules even when the certificate has a problem', () => {
    const host = setup();
    writeFileSync(host.acmeFile, acme(other));
    const result = host.run(['maintain']);
    expect(result.status).toBe(1);
    expect(result.calls).toContain(`nft -f ${host.stack}/mail-firewall.nft`);
  });

  const ALERT =
    'docker compose exec -T core node apps/core/src/main.ts admin mail-space --alert-gb 20';

  it('alerts on a mailbox over the threshold, without a word on whose it is (D-119)', () => {
    const host = setup();
    const fine = host.run(['space']);
    expect(fine.status, fine.stderr).toBe(0);
    expect(fine.calls).toContain(ALERT);
    const full = host.run(['space'], { FAKE_SPACE: '2' });
    expect(full.status).toBe(1);
    expect(full.stderr).toContain('admin mail-space');
    // Pas mesurée (core arrêté, Docker en erreur) : dit autrement, et jamais passé sous silence.
    for (const broken of [{ FAKE_SPACE: '1' }, { FAKE_CORE: 'error' }]) {
      const unknown = host.run(['space'], broken);
      expect(unknown.status).toBe(1);
      expect(unknown.stderr).toContain('non mesurée');
    }
    // Avant le premier déploiement, rien à mesurer.
    const early = host.run(['space'], { FAKE_CORE: 'none' });
    expect(early.status, early.stderr).toBe(0);
    expect(early.calls).not.toContain(ALERT);
  });

  it('measures apart from the certificate, once a day, so that neither hides the other', () => {
    const host = setup();
    writeFileSync(host.acmeFile, acme(wildcard));
    expect(host.run(['maintain']).calls).not.toContain(ALERT);
    const result = host.run(['install-space']);
    expect(result.status, result.stderr).toBe(0);
    const unit = (name: string) => readFileSync(join(host.units, name), 'utf8');
    expect(unit('newgate-mail-space.service')).toContain(
      `ExecStart=${host.stack}/mail-host.sh space`,
    );
    expect(unit('newgate-mail-space.timer')).toMatch(/^Persistent=true$/m);
    expect(result.calls).toContain('systemctl enable --now newgate-mail-space.timer');
  });

  it('leaves the measure for the next day while a deployment holds the folder', () => {
    const host = setup();
    const holder = spawn('flock', [host.stack, 'sleep', '20'], { stdio: 'ignore', detached: true });
    try {
      const free = () => spawnSync('flock', ['-n', host.stack, 'true']).status === 0;
      while (free()) spawnSync('sleep', ['0.05']);
      const result = host.run(['space'], { NEWGATE_LOCK_WAIT: '0' });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('déploiement');
      expect(result.calls).toEqual([]);
    } finally {
      process.kill(-(holder.pid ?? 0));
    }
  });

  it('checks that the rules are loaded and come back after a reboot', () => {
    const host = setup();
    expect(host.run(['check']).status).toBe(0);
    for (const FAKE_FAIL of ['list table inet newgate_mail', 'is-enabled']) {
      const result = host.run(['check'], { FAKE_FAIL });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('sudo ./mail-host.sh install');
    }
  });

  it('refuses to run without root, and an unknown command', () => {
    const host = setup();
    expect(host.run(['cert'], { NEWGATE_HOST_SKIP_ROOT: '' }).stderr).toContain('root');
    expect(host.run(['autre']).status).toBe(1);
  });
});
