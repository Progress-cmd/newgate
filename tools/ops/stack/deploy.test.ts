// deploy.sh (D-53), lancé avec des commandes docker et ss factices.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseInstance } from '../instance.ts';
import { exampleInstance, exampleMailInstance, withOffice } from './fixtures.ts';
import { loadTemplates, renderStack } from './render.ts';

const COMMIT = '0123456789abcdef0123456789abcdef01234567';

// docker factice : note chaque appel ; FAKE_FAIL contient le motif d'appel qui échoue.
const FAKE_DOCKER = `#!/bin/sh
echo "docker $*" >>"$FAKE_LOG"
case "$*" in
  *"up -d"*stalwart-plan*) echo "recovery-admin \${STALWART_RECOVERY_ADMIN:-}" >>"$FAKE_LOG" ;;
esac
case "$*" in
  *"$FAKE_FAIL"*) [ -n "$FAKE_FAIL" ] && exit 1 ;;
esac
case "$*" in
  "compose ps --all --format"*) printf 'core unhealthy\\nweb healthy\\n' ;;
  *"curl -s -m 5 http://1.1.1.1/") exit "\${FAKE_EGRESS:-28}" ;;
  "inspect --format {{range \\$p, \\$b := .HostConfig.PortBindings}}"*) printf '%b' "\${FAKE_TRAEFIK_PORTS:-100.64.0.1 993\\n0.0.0.0 25\\n}" ;;
  "compose ps -q clamd") echo "\${FAKE_CLAMD_ID:-}" ;;
  "stats --no-stream --format {{.MemUsage}} clamd1") echo "\${FAKE_CLAMD_MEM:-941MiB / 1.5GiB}" ;;
  *"exec -T freshclam nc -w 3 1.1.1.1 80") exit "\${FAKE_SCAN_EGRESS:-1}" ;;
  *"exec -T clamd nc -w 3 1.1.1.1 443") exit "\${FAKE_CLAMD_EGRESS:-1}" ;;
  "compose ps -q postgres") echo "\${FAKE_PG_STARTED:+pg}" ;;
  "compose ps -q keycloak") echo "\${FAKE_KC_STARTED:+kc}" ;;
  "inspect --format {{.State.StartedAt}} pg") echo "$FAKE_PG_STARTED" ;;
  "inspect --format {{.State.StartedAt}} kc") echo "$FAKE_KC_STARTED" ;;
  "compose ps -q") printf 'c1\\nc2\\n' ;;
  "compose ps --format {{.Name}}") printf 'newgate-web\\nnewgate-core\\n' ;;
  "inspect --format"*) case "$*" in *c2) echo "\${FAKE_BINDING:-{\\}}" ;; *) echo '{}' ;; esac ;;
  "compose run --rm -T admin mail-addresses") echo "stdin-addresses $(cat)" >>"$FAKE_LOG"; echo '{"fake":"aliases"}' ;;
  *"apply --stdin") echo "stdin-aliases $(cat)" >>"$FAKE_LOG" ;;
  *"query Domain --fields name,dnsZoneFile --json") echo '{"fake":"zones"}' ;;
  "compose run --rm -T admin mail-dns") echo "stdin-dns $(cat | tr '\\n' ' ')" >>"$FAKE_LOG"; echo '; enregistrements' ;;
  "compose logs --tail 50 core") echo "journal de core" ;;
  "network inspect --format {{.Internal}}"*) echo "\${FAKE_PROXY_INTERNAL:-true}" ;;
  "network inspect --format {{range"*) printf '%b' "\${FAKE_PROXY_MEMBERS:-traefik 10.213.78.2/24\\nnewgate-web 10.213.78.130/24\\n}" ;;
esac
exit 0
`;

// mail-host.sh factice : son vrai comportement est dans mail-host.test.ts.
const FAKE_HOST = `#!/bin/sh
echo "mail-host $*" >>"$FAKE_LOG"
case "$*" in "\${FAKE_HOST_FAIL:-@}") exit 1 ;; esac
exit 0
`;

// scan-host.sh factice : son vrai comportement est dans scan.test.ts. `db` rend FAKE_SCAN_DB au premier appel
// (2 : volume vide), FAKE_SCAN_DB_AFTER ensuite.
const FAKE_SCAN_HOST = `#!/bin/sh
echo "scan-host $*" >>"$FAKE_LOG"
case "$*" in
  db)
    n=$(cat "$FAKE_LOG.db" 2>/dev/null || echo 0)
    echo $((n + 1)) >"$FAKE_LOG.db"
    if [ "$n" -eq 0 ]; then exit "\${FAKE_SCAN_DB:-0}"; fi
    exit "\${FAKE_SCAN_DB_AFTER:-0}" ;;
  "\${FAKE_SCAN_FAIL:-@}") exit 1 ;;
esac
exit 0
`;

// stat factice : propriétaire et mode de la clé de preuve, que le test ne peut pas donner à 1001.
const FAKE_STAT = `#!/bin/sh
echo "\${FAKE_KEY_STAT:-1001 400}"
`;

// ss factice : le second relevé peut montrer un port de plus.
const FAKE_SS = `#!/bin/sh
n=$(cat "$FAKE_SS_COUNT" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" >"$FAKE_SS_COUNT"
if [ "$n" -ge "\${FAKE_SS_FAIL:-99}" ]; then exit 1; fi
echo "LISTEN 0 4096 127.0.0.1:22 0.0.0.0:*"
echo "LISTEN 0 4096 100.64.0.1:443 0.0.0.0:*"
echo "LISTEN 0 4096 [::]:22 [::]:*"
echo "LISTEN 0 4096 127.0.0.53%lo:53 0.0.0.0:*"
echo "LISTEN 0 4096 *:5353 *:*"
if [ "$n" -ge 2 ] && [ -n "\${FAKE_LOOPBACK_PORT:-}" ]; then
  echo "LISTEN 0 4096 127.0.0.1:35457 0.0.0.0:*"
  echo "LISTEN 0 4096 [::1]:43083 [::]:*"
fi
if [ "$n" -ge 2 ] && [ -n "\${FAKE_EXTRA_PORT:-}" ]; then echo "LISTEN 0 4096 0.0.0.0:5432 0.0.0.0:*"; fi
if [ "$n" -lt 2 ] || [ -z "\${FAKE_GONE_PORT:-}" ]; then echo "LISTEN 0 4096 0.0.0.0:8443 0.0.0.0:*"; fi
`;

function deploy(
  env: Record<string, string> = {},
  opts: {
    keycloakEnv?: string;
    secretsUnderStacks?: boolean;
    mail?: boolean;
    relayPassword?: string;
    /** Éditeur Office : modules de sécurité du noyau, contenu de la clé de preuve et de newgate-admin.env. */
    office?: { lsm?: string; proofKey?: string; adminEnv?: string };
    /** Contenu de newgate-admin.env, newgate-worker.env et newgate-core.env, et mémoire disponible (kB, /proc/meminfo). */
    adminEnv?: string;
    workerEnv?: string;
    coreEnv?: string;
    memAvailableKb?: number;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'ng-deploy-'));
  const stack = join(root, 'stacks', 'newgate');
  const bin = join(root, 'bin');
  const secrets =
    opts.secretsUnderStacks === true ? join(root, 'stacks', 'secrets') : join(root, 'secrets');
  mkdirSync(stack, { recursive: true });
  mkdirSync(bin);
  mkdirSync(secrets, { recursive: true });
  writeFileSync(
    join(secrets, 'newgate-keycloak.env'),
    opts.keycloakEnv ?? 'KC_DB_PASSWORD=x\nNEWGATE_ADMIN_CLIENT_SECRET=dev-secret-value\n',
  );
  const base =
    opts.mail === true || opts.relayPassword !== undefined
      ? exampleMailInstance({ ...MAIL, ...(opts.relayPassword === undefined ? {} : RELAY) })
      : exampleInstance();
  const lsm = join(root, 'lsm');
  if (opts.office?.lsm !== undefined) writeFileSync(lsm, opts.office.lsm);
  if (opts.office?.proofKey !== undefined) {
    writeFileSync(join(secrets, 'newgate-office-proof.pem'), opts.office.proofKey);
  }
  // Secrets de l'antivirus (D-88) et accès de admin au drive : exigés de toute instance.
  writeFileSync(
    join(secrets, 'newgate-admin.env'),
    opts.office?.adminEnv ?? opts.adminEnv ?? ADMIN_ENV,
  );
  writeFileSync(join(secrets, 'newgate-worker.env'), opts.workerEnv ?? WORKER_ENV);
  writeFileSync(join(secrets, 'newgate-core.env'), opts.coreEnv ?? CORE_ENV);
  const meminfo = join(root, 'meminfo');
  writeFileSync(
    meminfo,
    `MemTotal:       16384000 kB\nMemFree:         1000000 kB\nMemAvailable:   ${String(opts.memAvailableKb ?? 6_291_456)} kB\n`,
  );
  const files = renderStack(
    parseInstance({
      ...(opts.office ? withOffice(base) : base),
      paths: { data: join(root, 'data'), secretsDir: secrets },
      uid: process.getuid?.() ?? 1000,
      gid: process.getgid?.() ?? 1000,
    }),
    {
      commit: COMMIT,
      digests: { core: 'sha256:a', worker: 'sha256:b', web: 'sha256:c', stalwart: 'sha256:d' },
    },
    '2026-12-08',
    loadTemplates(),
  );
  writeFileSync(join(stack, 'deploy.sh'), files['deploy.sh'], { mode: 0o755 });
  writeFileSync(join(stack, 'compose.yaml'), files['compose.yaml']);
  writeFileSync(join(stack, 'account.sh'), FAKE_HOST.replace('mail-host', 'account'), {
    mode: 0o755,
  });
  writeFileSync(join(stack, 'mail-host.sh'), FAKE_HOST, { mode: 0o755 });
  writeFileSync(join(stack, 'wal-backup.sh'), FAKE_HOST.replace('mail-host', 'wal-backup'), {
    mode: 0o755,
  });
  writeFileSync(join(stack, 'scan-host.sh'), FAKE_SCAN_HOST, { mode: 0o755 });
  if (opts.relayPassword) writeFileSync(join(secrets, 'newgate-mail-relay'), opts.relayPassword);
  writeFileSync(join(stack, 'mail-addresses.json'), files['mail-addresses.json']);
  writeFileSync(join(bin, 'docker'), FAKE_DOCKER);
  writeFileSync(join(bin, 'ss'), FAKE_SS);
  writeFileSync(join(bin, 'stat'), FAKE_STAT, { mode: 0o755 });
  writeFileSync(join(bin, 'nproc'), 'echo "${FAKE_NPROC:-4}"\n', { mode: 0o755 });
  chmodSync(join(bin, 'docker'), 0o755);
  chmodSync(join(bin, 'ss'), 0o755);
  const log = join(root, 'calls.log');
  writeFileSync(log, '');
  const result = spawnSync('sh', [join(stack, 'deploy.sh')], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      FAKE_LOG: log,
      FAKE_SS_COUNT: join(root, 'ss.count'),
      FAKE_FAIL: '',
      NEWGATE_LSM_FILE: lsm,
      NEWGATE_MEMINFO_FILE: meminfo,
      ...env,
    },
  });
  const calls = readFileSync(log, 'utf8').trim().split('\n');
  return { ...result, calls, root, stack, stacks: join(root, 'stacks') };
}

const ADMIN_ENV = [
  'NEWGATE_PG_PASSWORD_DRIVE=x',
  'NEWGATE_DATABASE_URL_DRIVE=postgres://ng_drive:x@newgate-postgres:5432/newgate',
  'NEWGATE_RELAY_DATABASE_URL_DRIVE=postgres://ngr_drive:x@newgate-postgres:5432/newgate',
  'NEWGATE_PG_WORKER_PASSWORD_DRIVE=x',
  'NEWGATE_PG_PASSWORD_EMAIL=x',
  'NEWGATE_PG_RELAY_PASSWORD_EMAIL=x',
  '',
].join('\n');
const CORE_ENV = 'NEWGATE_DATABASE_URL_EMAIL=postgres://ng_email:x@newgate-postgres:5432/newgate\n';
const WORKER_ENV = [
  'NEWGATE_RELAY_DATABASE_URL_EMAIL=postgres://ngr_email:x@newgate-postgres:5432/newgate',
  'NEWGATE_WORKER_DATABASE_URL_DRIVE=postgres://ngw_drive:x@newgate-postgres:5432/newgate',
  '',
].join('\n');

const MAIL = {
  domains: { primary: 'example.org', secondary: [] },
  addresses: { francis: ['francis@example.org'] },
  outbound: { mode: 'direct' },
};

const RELAY = {
  outbound: { mode: 'relay', host: 'smtp.relais.example', port: 465, username: 'newgate' },
};

const CLI =
  'docker compose --profile setup exec -T stalwart-plan sh -c exec stalwart-cli --url http://127.0.0.1:8081 --user admin --password "${STALWART_RECOVERY_ADMIN#admin:}"';
const KEYCLOAK_UP = 'docker compose up -d --wait --wait-timeout 300 keycloak';
const MAIL_ADDRESSES = 'docker compose run --rm -T admin mail-addresses';
const ALIASES_APPLY = `${CLI} apply --stdin`;
const ZONES = `${CLI} query Domain --fields name,dnsZoneFile --json`;
const MAIL_DNS = 'docker compose run --rm -T admin mail-dns';

const PLAN_APPLY =
  'docker compose --profile setup exec -T stalwart-plan sh -c exec stalwart-cli --url http://127.0.0.1:8081 --user admin --password "${STALWART_RECOVERY_ADMIN#admin:}" apply --file /etc/stalwart/plan.ndjson';

const PROBE = 'docker compose exec -T core node apps/core/src/main.ts admin check-stalwart';

const MEMBERS =
  'docker network inspect --format {{range .Containers}}{{println .Name .IPv4Address}}{{end}} newgate-proxy';

const SCAN_BACKFILL = 'docker compose run --rm admin drive scan-backfill';
const CLAMD_UP = 'docker compose up -d --wait --wait-timeout 300 clamd freshclam';
const FRESHCLAM_ONCE =
  'docker compose run --rm --no-deps freshclam --foreground --stdout --config-file=/etc/clamav/freshclam.conf';

const fullUp = (calls: string[]) =>
  calls.some((c) => /^docker compose up -d --remove-orphans --wait --wait-timeout 300$/.test(c));

describe('deploy.sh', () => {
  it('deploys in order, then reminds to commit /srv/stacks', () => {
    const r = deploy();
    expect(r.status, r.stderr).toBe(0);
    const order = [
      'docker network inspect --format {{.Internal}} newgate-proxy',
      'docker compose config -q',
      'docker compose --profile admin pull',
      'docker compose up -d --wait --wait-timeout 300 postgres seaweedfs',
      'docker compose run --rm admin bootstrap',
      'docker compose run --rm admin create-bucket',
      'docker compose run --rm admin migrate',
      'scan-host db',
      // Les signatures sont là : clamd et freshclam démarrent, et l'on attend clamd sain (D-88).
      CLAMD_UP,
      'docker compose stop stalwart',
      'docker compose --profile setup up -d --wait --wait-timeout 300 stalwart-plan',
      PLAN_APPLY,
      'docker compose --profile setup rm -sf stalwart-plan',
      'docker compose up -d --remove-orphans --wait --wait-timeout 300',
      MEMBERS,
      PROBE,
      // Le nouveau worker et un clamd sain sont en place, et tous les contrôles d'étanchéité ont passé : le
      // rattrapage met alors en file les contenus d'avant l'analyse (D-93).
      SCAN_BACKFILL,
    ];
    const positions = order.map((c) => r.calls.indexOf(c));
    expect(
      positions.every((p) => p >= 0),
      r.calls.join('\n'),
    ).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(r.stdout).toContain(COMMIT);
    expect(r.stdout).toContain(`git -C ${r.stacks} add -A && git -C ${r.stacks} commit`);
  });

  it('refuses a Traefik network that does not exist, naming the command that creates it (D-71)', () => {
    const r = deploy({ FAKE_FAIL: 'network inspect' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('docker network create --internal --subnet');
    expect(r.stderr).toContain('--ip-range');
    expect(r.stderr).toContain('newgate-proxy');
    expect(r.stderr).not.toContain('sudo');
    expect(r.calls.some((c) => c.includes(' pull'))).toBe(false);
  });

  it('refuses a Traefik network that is not internal: a neighbour would reach NewGate directly (D-71)', () => {
    const r = deploy({ FAKE_PROXY_INTERNAL: 'false' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('newgate-proxy');
    expect(r.stderr).toContain('--internal');
    expect(r.calls.some((c) => c.includes(' pull'))).toBe(false);
  });

  it('stops the stack when a NewGate container holds the address of Traefik (D-71)', () => {
    // web deviendrait le proxy de confiance de core et de Keycloak.
    const r = deploy({
      FAKE_PROXY_MEMBERS: 'newgate-web 10.213.78.2/24\\ntraefik 10.213.78.3/24\\n',
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('10.213.78.2');
    expect(r.calls).toContain('docker compose down');
  });

  it('knows the containers of the stack by compose, not by a newgate- prefix another stack may use', () => {
    const r = deploy({
      FAKE_PROXY_MEMBERS:
        'newgate-rehearsal-traefik 10.213.78.2/24\\nnewgate-web 10.213.78.130/24\\n',
    });
    expect(r.status, r.stderr).toBe(0);
    const other = deploy({
      FAKE_PROXY_MEMBERS: 'traefik 10.213.78.2/24\\nnewgate-other 10.213.78.140/24\\n',
    });
    expect(other.status).toBe(1);
    expect(other.stderr).toContain('newgate-other');
  });

  it('stops the stack when no container holds the address of Traefik (D-71)', () => {
    const r = deploy({ FAKE_PROXY_MEMBERS: 'newgate-web 10.213.78.130/24\\n' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('10.213.78.2');
    expect(r.calls).toContain('docker compose down');
  });

  it('stops the stack when a container of another stack joins the proxy network (D-71)', () => {
    const r = deploy({
      FAKE_PROXY_MEMBERS:
        'traefik 10.213.78.2/24\\nother-app 10.213.78.140/24\\nnewgate-web 10.213.78.130/24\\n',
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('other-app');
    expect(r.calls).toContain('docker compose down');
  });

  it('stops before pulling when compose.yaml is invalid', () => {
    const r = deploy({ FAKE_FAIL: 'compose config -q' });
    expect(r.status).toBe(1);
    expect(r.calls.some((c) => c.includes(' pull'))).toBe(false);
  });

  it('starts nothing more when the migration fails', () => {
    const r = deploy({ FAKE_FAIL: 'run --rm admin migrate' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('admin migrate');
    expect(fullUp(r.calls)).toBe(false);
  });

  it('applies the Stalwart plan with a one-time admin password that never reaches a command line (D-66)', () => {
    const r = deploy();
    expect(r.status, r.stderr).toBe(0);
    const admin = r.calls.find((c) => c.startsWith('recovery-admin '));
    expect(admin).toMatch(/^recovery-admin admin:[0-9a-f]{32,}$/);
    const password = (admin ?? '').slice('recovery-admin admin:'.length);
    expect(r.calls.filter((c) => c.startsWith('docker ')).join('\n')).not.toContain(password);
  });

  it('starts nothing more and removes the recovery container when the Stalwart plan fails', () => {
    const r = deploy({ FAKE_FAIL: 'exec -T stalwart-plan' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('plan Stalwart');
    expect(r.calls).toContain('docker compose --profile setup rm -sf stalwart-plan');
    expect(fullUp(r.calls)).toBe(false);
  });

  it('applies the readable addresses after the plan and before the full start (D-74)', () => {
    const r = deploy({}, { mail: true });
    expect(r.status, r.stderr).toBe(0);
    const order = [
      'docker compose run --rm admin migrate',
      KEYCLOAK_UP,
      // Une adresse créée pendant la lecture serait défaite par le plan (D-105).
      'docker compose stop core',
      MAIL_ADDRESSES,
      'docker compose stop stalwart',
      PLAN_APPLY,
      ALIASES_APPLY,
      ZONES,
      'docker compose --profile setup rm -sf stalwart-plan',
      'docker compose up -d --remove-orphans --wait --wait-timeout 300',
      PROBE,
      SCAN_BACKFILL,
      MAIL_DNS,
    ];
    const positions = order.map((c) => r.calls.indexOf(c));
    expect(
      positions.every((p) => p >= 0),
      r.calls.join('\n'),
    ).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(r.calls.find((c) => c.startsWith('stdin-addresses '))).toContain('francis@example.org');
    expect(r.calls).toContain('stdin-aliases {"fake":"aliases"}');
    expect(r.calls.find((c) => c.startsWith('stdin-dns '))).toMatch(
      /francis@example\.org.*\{"fake":"zones"\}/,
    );
    expect(readFileSync(join(r.stack, 'dns-records.txt'), 'utf8')).toBe('; enregistrements\n');
    expect(r.stdout).toContain('dns-records.txt');
  });

  it('checks the firewall and exports the certificate before anything starts (D-82)', () => {
    const r = deploy({}, { mail: true });
    const order = [
      'mail-host check',
      // Les règles de ce rendu, pas celles du dernier « install ».
      'mail-host firewall',
      'wal-backup check',
      'docker compose --profile admin pull',
      'mail-host export',
      'docker compose stop stalwart',
      'docker compose up -d --remove-orphans --wait --wait-timeout 300',
      'docker compose exec -T stalwart curl -s -m 5 http://1.1.1.1/',
      // Stalwart sert bien ce certificat.
      'mail-host cert',
    ];
    const positions = order.map((c) => r.calls.indexOf(c));
    expect(
      positions.every((p) => p >= 0),
      r.calls.join('\n'),
    ).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it('restarts a Keycloak older than Postgres: its database connections are dead', () => {
    const restart = 'docker compose restart keycloak';
    const FAKE_PG_STARTED = '2026-12-12T20:00:05.5Z';
    for (const mail of [true, false]) {
      const r = deploy({ FAKE_PG_STARTED, FAKE_KC_STARTED: '2026-12-01T08:00:00.123Z' }, { mail });
      expect(r.status, r.stderr).toBe(0);
      const at = r.calls.indexOf(restart);
      expect(at).toBeGreaterThan(
        r.calls.indexOf('docker compose up -d --wait --wait-timeout 300 postgres seaweedfs'),
      );
      // Avant les migrations : leur échec ne laisse pas la connexion en panne.
      expect(at).toBeLessThan(r.calls.indexOf('docker compose run --rm admin bootstrap'));
    }
    const recent = deploy({ FAKE_PG_STARTED, FAKE_KC_STARTED: '2026-12-12T20:00:09Z' });
    expect(recent.calls).not.toContain(restart);
    // Première installation : Keycloak n'existe pas encore.
    expect(deploy({ FAKE_PG_STARTED }).calls).not.toContain(restart);
  });

  it('changes nothing when the firewall is not installed, or no certificate covers the mail host', () => {
    for (const [FAKE_HOST_FAIL, forbidden] of [
      ['check', ' pull'],
      ['export', 'compose stop stalwart'],
    ] as const) {
      const r = deploy({ FAKE_HOST_FAIL }, { mail: true });
      expect(r.status).toBe(1);
      expect(r.calls.some((c) => c.includes(forbidden))).toBe(false);
    }
  });

  it('creates the journal directory for Postgres, and wants its copy in place (D-82)', () => {
    const r = deploy({}, { mail: true });
    expect(statSync(join(r.root, 'data', 'wal')).mode & 0o777).toBe(0o700);
    expect(existsSync(join(deploy().root, 'data', 'wal'))).toBe(false);
    const skipped = deploy({ NEWGATE_WAL_SKIP: '1' }, { mail: true });
    expect(skipped.status).toBe(0);
    expect(skipped.calls).not.toContain('wal-backup check');
  });

  it('stops the stack when Stalwart reaches the Internet outside the allowed ports', () => {
    const r = deploy({ FAKE_EGRESS: '0' }, { mail: true });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('mail-host.sh');
    expect(r.calls).toContain('docker compose down');
  });

  it('stops the stack when Traefik opens a private mail port on every address (D-82)', () => {
    for (const ports of ['0.0.0.0 993\\n', ' 465\\n', ':: 587\\n']) {
      const r = deploy({ FAKE_TRAEFIK_PORTS: ports }, { mail: true });
      expect(r.status, ports).toBe(1);
      expect(r.stderr).toMatch(/993|465|587/);
      expect(r.calls).toContain('docker compose down');
    }
  });

  it('needs the password of the relay before anything starts, in relay mode only', () => {
    const missing = deploy({}, { relayPassword: '' });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('newgate-mail-relay');
    expect(missing.calls.some((c) => c.includes(' pull'))).toBe(false);
    const present = deploy({}, { relayPassword: 'dev-relais' });
    expect(present.status, present.stderr).toBe(0);
  });

  it('leaves Stalwart running when the addresses cannot be computed', () => {
    const r = deploy({ FAKE_FAIL: 'admin mail-addresses' }, { mail: true });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('mail-addresses');
    expect(r.calls).toContain('docker compose start core');
    expect(r.calls).not.toContain('docker compose stop stalwart');
  });

  it('starts nothing more and removes the recovery container when the addresses are refused', () => {
    const r = deploy({ FAKE_FAIL: 'apply --stdin' }, { mail: true });
    expect(r.status).toBe(1);
    expect(r.calls).toContain('docker compose --profile setup rm -sf stalwart-plan');
    expect(fullUp(r.calls)).toBe(false);
  });

  it('has no mail step without a mail section', () => {
    const r = deploy();
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls.filter((c) => c.includes('mail-'))).toEqual([]);
  });

  it('wants Landlock and the proof key before anything moves, only with the office editor', () => {
    const ready = {
      lsm: 'lockdown,capability,landlock,yama',
      proofKey: 'dev-proof-key',
      adminEnv: ADMIN_ENV,
    };
    const ok = deploy({}, { office: ready });
    expect(ok.status, ok.stderr).toBe(0);
    expect(deploy().stdout).not.toMatch(/office|landlock/i);
    for (const [office, message] of [
      [{ ...ready, lsm: 'lockdown,capability,yama' }, /Landlock/],
      [{ ...ready, lsm: 'capability,landlock2' }, /Landlock/],
      [{ proofKey: ready.proofKey }, /Landlock/],
      [{ lsm: ready.lsm }, /newgate-office-proof\.pem.*secrets\.sh/],
      [{ ...ready, proofKey: '' }, /newgate-office-proof\.pem.*secrets\.sh/],
      // `office revoke` lit l'accès à la base de drive dans newgate-admin.env.
      [
        { ...ready, adminEnv: 'NEWGATE_PG_PASSWORD_DRIVE=x\n' },
        /NEWGATE_DATABASE_URL_DRIVE.*secrets\.sh/,
      ],
      [
        { ...ready, adminEnv: 'NEWGATE_DATABASE_URL_DRIVE=\n' },
        /NEWGATE_DATABASE_URL_DRIVE.*secrets\.sh/,
      ],
    ] as const) {
      const r = deploy({}, { office });
      expect(r.status, JSON.stringify(office)).toBe(1);
      expect(r.stderr).toMatch(message);
      // Ni téléchargement, ni arrêt, ni démarrage.
      expect(r.calls.filter((c) => c !== '')).toEqual([]);
    }
    // Collabora prend 2 cœurs (cpus: 2) : Docker refuserait le conteneur après l'arrêt des autres.
    const single = deploy({ FAKE_NPROC: '1' }, { office: ready });
    expect(single.status).toBe(1);
    expect(single.stderr).toMatch(/2 cœurs.*rien n'est démarré/);
    expect(single.calls.filter((c) => c !== '')).toEqual([]);
    expect(deploy({ FAKE_NPROC: '1' }).status).toBe(0);
    // Illisible par Collabora, ou lisible par d'autres.
    for (const FAKE_KEY_STAT of ['0 400', '1001 644', '1001 0']) {
      const r = deploy({ FAKE_KEY_STAT }, { office: ready });
      expect(r.status, FAKE_KEY_STAT).toBe(1);
      expect(r.stderr).toMatch(/newgate-office-proof\.pem.*chown 1001:1001.*chmod 400/);
      expect(r.calls.filter((c) => c !== '')).toEqual([]);
    }
  });

  it('fails when Stalwart refuses the derived tokens of core, naming the way out (D-69)', () => {
    const r = deploy({ FAKE_FAIL: 'admin check-stalwart' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('restart stalwart');
  });

  it('fails with the last 50 log lines of a service that never became healthy', () => {
    const r = deploy({ FAKE_FAIL: 'up -d --wait --wait-timeout 300' });
    expect(r.status).toBe(1);
    expect(r.calls).toContain('docker compose logs --tail 50 core');
    expect(r.calls).not.toContain('docker compose logs --tail 50 web');
    expect(r.stdout + r.stderr).toContain('journal de core');
  });

  it('fails when a new port listens after the deployment', () => {
    const r = deploy({ FAKE_EXTRA_PORT: '1' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('0.0.0.0:5432');
  });

  it('fails when a container publishes a port', () => {
    const r = deploy({ FAKE_BINDING: '{"5432/tcp":[{"HostIp":"","HostPort":"5432"}]}' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('port publié');
  });

  it('refuses to start Keycloak without the secret of newgate-admin (the realm would keep a public value)', () => {
    for (const keycloakEnv of [
      'KC_DB_PASSWORD=x\n',
      'KC_DB_PASSWORD=x\nNEWGATE_ADMIN_CLIENT_SECRET=\n',
    ]) {
      const r = deploy({}, { keycloakEnv });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('NEWGATE_ADMIN_CLIENT_SECRET');
      expect(r.calls.some((c) => c.includes(' pull'))).toBe(false);
    }
  });

  it('refuses secrets kept under the stacks directory (git add -A would publish them)', () => {
    const r = deploy({}, { secretsUnderStacks: true });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('secrets');
    expect(r.calls.some((c) => c.includes(' pull'))).toBe(false);
  });

  it('stops the stack when a container publishes a port', () => {
    const r = deploy({ FAKE_BINDING: '{"5432/tcp":[{"HostIp":"","HostPort":"5432"}]}' });
    expect(r.status).toBe(1);
    expect(r.calls).toContain('docker compose down');
  });

  it('ignores a port that another stack closed meanwhile', () => {
    const r = deploy({ FAKE_GONE_PORT: '1' });
    expect(r.status, r.stderr).toBe(0);
  });

  it('ignores a loopback listener opened meanwhile by another process of the host', () => {
    // Les ports publiés par la stack, boucle locale comprise, sont vus par PortBindings.
    const r = deploy({ FAKE_LOOPBACK_PORT: '1' });
    expect(r.status, r.stderr).toBe(0);
  });

  it('refuses to deploy when ss cannot list the ports', () => {
    const r = deploy({ FAKE_SS_FAIL: '1' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('ss');
    expect(fullUp(r.calls)).toBe(false);
  });

  it('stops the stack when ss fails after the start, instead of comparing an empty list', () => {
    const r = deploy({ FAKE_SS_FAIL: '2' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('ss');
    expect(r.calls).toContain('docker compose down');
  });

  it('compares the ports whatever the locale of the server', () => {
    // sort et comm suivent la locale : en français, l'ordre de sort -u ne convient pas à comm.
    const r = deploy({ LANG: 'fr_FR.UTF-8', LC_ALL: 'fr_FR.UTF-8' });
    expect(r.stderr).not.toContain('comm');
    expect(r.status, r.stderr).toBe(0);
  });
});

describe('deploy.sh antivirus (D-88, D-93)', () => {
  /** Seuls appels permis avant le refus : la lecture de la mémoire de clamd. */
  const moved = (calls: string[]) =>
    calls.filter((c) => c !== '' && !/^docker (compose ps -q clamd|stats )/.test(c));

  it('refuses to start when the memory left cannot hold clamd and 512 MiB, giving both numbers', () => {
    // 1 000 Mio disponibles, clamd éteint : memory.clamd 1 536 + 512 = 2 048 Mio sont nécessaires.
    const r = deploy({}, { memAvailableKb: 1000 * 1024 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/1000 Mio/);
    expect(r.stderr).toMatch(/2048 Mio/);
    expect(r.stderr).toContain('1536');
    expect(r.stderr).toContain("rien n'est démarré");
    // Aucune action : ni téléchargement, ni arrêt, ni démarrage.
    expect(moved(r.calls)).toEqual([]);
  });

  it('adds back the memory clamd already holds, so that a redeployment is not refused for it', () => {
    // 1 100 Mio disponibles + 941 Mio déjà à clamd = 2 041 : sous 2 048, refus, avec les deux nombres.
    const tight = deploy(
      { FAKE_CLAMD_ID: 'clamd1', FAKE_CLAMD_MEM: '941MiB / 1.5GiB' },
      { memAvailableKb: 1100 * 1024 },
    );
    expect(tight.status).toBe(1);
    expect(tight.stderr).toMatch(/1100 Mio/);
    expect(tight.stderr).toMatch(/941 Mio/);
    expect(tight.stderr).toMatch(/2048 Mio/);
    const enough = deploy(
      { FAKE_CLAMD_ID: 'clamd1', FAKE_CLAMD_MEM: '941MiB / 1.5GiB' },
      { memAvailableKb: 1200 * 1024 },
    );
    expect(enough.status, enough.stderr).toBe(0);
    // Pile à 1,2 Gio en GiB.
    const gib = deploy(
      { FAKE_CLAMD_ID: 'clamd1', FAKE_CLAMD_MEM: '1.2GiB / 1.5GiB' },
      { memAvailableKb: 900 * 1024 },
    );
    expect(gib.status, gib.stderr).toBe(0);
  });

  it('wants the analysis role and the access to the drive in the secrets before anything moves', () => {
    for (const [opts, key] of [
      [
        { adminEnv: ADMIN_ENV.replace(/NEWGATE_PG_WORKER_PASSWORD_DRIVE=x\n/, '') },
        'NEWGATE_PG_WORKER_PASSWORD_DRIVE',
      ],
      [
        { adminEnv: ADMIN_ENV.replace(/NEWGATE_DATABASE_URL_DRIVE=.*\n/, '') },
        'NEWGATE_DATABASE_URL_DRIVE',
      ],
      [
        { adminEnv: ADMIN_ENV.replace(/NEWGATE_RELAY_DATABASE_URL_DRIVE=.*\n/, '') },
        'NEWGATE_RELAY_DATABASE_URL_DRIVE',
      ],
      [
        { adminEnv: ADMIN_ENV.replace(/NEWGATE_PG_PASSWORD_EMAIL=x\n/, '') },
        'NEWGATE_PG_PASSWORD_EMAIL',
      ],
      [{ coreEnv: '' }, 'NEWGATE_DATABASE_URL_EMAIL'],
      [
        { workerEnv: WORKER_ENV.replace(/NEWGATE_RELAY_DATABASE_URL_EMAIL=.*\n/, '') },
        'NEWGATE_RELAY_DATABASE_URL_EMAIL',
      ],
      [{ workerEnv: '' }, 'NEWGATE_WORKER_DATABASE_URL_DRIVE'],
      [{ workerEnv: 'NEWGATE_WORKER_DATABASE_URL_DRIVE=\n' }, 'NEWGATE_WORKER_DATABASE_URL_DRIVE'],
    ] as const) {
      const r = deploy({}, opts);
      expect(r.status, key).toBe(1);
      expect(r.stderr, key).toMatch(new RegExp(`${key}.*secrets\\.sh`));
      expect(
        r.calls.filter((c) => c !== ''),
        key,
      ).toEqual([]);
    }
  });

  it('checks the firewall of scan-out and reloads the rules of this rendering, before anything starts', () => {
    const r = deploy();
    expect(r.status, r.stderr).toBe(0);
    const order = [
      'scan-host check',
      'scan-host firewall',
      'docker compose --profile admin pull',
      'docker compose up -d --wait --wait-timeout 300 postgres seaweedfs',
    ];
    const positions = order.map((c) => r.calls.indexOf(c));
    expect(
      positions.every((p) => p >= 0),
      r.calls.join('\n'),
    ).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    for (const FAKE_SCAN_FAIL of ['check', 'firewall']) {
      const failed = deploy({ FAKE_SCAN_FAIL });
      expect(failed.status, FAKE_SCAN_FAIL).toBe(1);
      expect(failed.stderr).toContain('scan-out');
      expect(failed.calls.some((c) => c.includes(' pull'))).toBe(false);
    }
  });

  it('skips the firewall and the exit probe of freshclam when told so, as the mail does', () => {
    const r = deploy({ NEWGATE_FIREWALL_SKIP: '1' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls.filter((c) => c.startsWith('scan-host') && c !== 'scan-host db')).toEqual([]);
    expect(r.calls.some((c) => c.includes('exec -T freshclam'))).toBe(false);
    // Celle de clamd ne dépend pas du pare-feu de l'hôte : le réseau scan est interne.
    expect(r.calls.some((c) => c.includes('exec -T clamd nc'))).toBe(true);
  });

  it('runs the backfill of the analysis after the migrations AND after the whole stack is up (D-93)', () => {
    // Avant ce démarrage, l'ancien worker (qui ne connaît pas les événements d'analyse) tourne encore : il les
    // acquitterait sans les traiter, et `scan_queued_at` déjà posé, un second rattrapage ne les republierait pas.
    const r = deploy();
    const migrate = r.calls.indexOf('docker compose run --rm admin migrate');
    const up = r.calls.findIndex((c) =>
      /^docker compose up -d --remove-orphans --wait --wait-timeout 300$/.test(c),
    );
    const backfill = r.calls.indexOf(SCAN_BACKFILL);
    expect(migrate).toBeGreaterThanOrEqual(0);
    expect(up).toBeGreaterThan(migrate);
    expect(backfill).toBeGreaterThan(up);
    expect(r.calls.indexOf(CLAMD_UP)).toBeLessThan(backfill);
    expect(r.calls.filter((c) => c === SCAN_BACKFILL)).toHaveLength(1);
  });

  it('says the stack is already started when the backfill fails, and leaves it running (resumable)', () => {
    const failed = deploy({ FAKE_FAIL: 'drive scan-backfill' });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('scan-backfill');
    expect(failed.stderr).toContain('démarrée');
    expect(failed.calls).not.toContain('docker compose down');
  });

  it('has run every tightness check before the backfill, so that its failure leaves a checked stack', () => {
    // Ces contrôles font tomber la stack (stop_and_fail) : un rattrapage en échec ne doit pas les sauter.
    const failed = deploy({ FAKE_FAIL: 'drive scan-backfill' });
    expect(failed.status).toBe(1);
    const backfill = failed.calls.indexOf(SCAN_BACKFILL);
    expect(backfill).toBeGreaterThanOrEqual(0);
    for (const check of [
      MEMBERS,
      'docker compose exec -T clamd nc -w 3 1.1.1.1 443',
      'docker compose exec -T freshclam nc -w 3 1.1.1.1 80',
      PROBE,
      'docker inspect --format {{json .HostConfig.PortBindings}} c1',
    ]) {
      const at = failed.calls.indexOf(check);
      expect(at, `${check}\n${failed.calls.join('\n')}`).toBeGreaterThanOrEqual(0);
      expect(at, check).toBeLessThan(backfill);
    }
  });

  it('starts clamd with its signatures, and waits for it to be healthy before touching Stalwart', () => {
    const r = deploy();
    expect(r.calls).toContain(CLAMD_UP);
    expect(r.calls.indexOf(CLAMD_UP)).toBeLessThan(r.calls.indexOf('docker compose stop stalwart'));
    // Pas de freshclam ponctuel : le volume des signatures a déjà son contenu.
    expect(r.calls).not.toContain(FRESHCLAM_ONCE);
    expect(r.calls.filter((c) => c === 'scan-host db')).toHaveLength(1);
    const unhealthy = deploy({ FAKE_FAIL: 'up -d --wait --wait-timeout 300 clamd freshclam' });
    expect(unhealthy.status).toBe(1);
    expect(unhealthy.stderr).toContain('non sain');
    expect(unhealthy.calls).not.toContain('docker compose stop stalwart');
  });

  it('downloads the signatures once, and waits for it, when the volume is empty, before starting clamd', () => {
    const r = deploy({ FAKE_SCAN_DB: '2' });
    expect(r.status, r.stderr).toBe(0);
    const order = [
      'scan-host db',
      'docker compose stop freshclam',
      FRESHCLAM_ONCE,
      'scan-host db',
      CLAMD_UP,
    ];
    let from = -1;
    for (const call of order) {
      const at = r.calls.indexOf(call, from + 1);
      expect(at, `${call}\n${r.calls.join('\n')}`).toBeGreaterThan(from);
      from = at;
    }
  });

  it('starts nothing when the first download fails or leaves the volume empty', () => {
    const failed = deploy({ FAKE_SCAN_DB: '2', FAKE_FAIL: 'freshclam --foreground' });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('freshclam');
    expect(failed.calls).not.toContain(CLAMD_UP);
    expect(failed.calls).not.toContain('docker compose stop stalwart');
    const still = deploy({ FAKE_SCAN_DB: '2', FAKE_SCAN_DB_AFTER: '2' });
    expect(still.status).toBe(1);
    expect(still.calls).not.toContain(CLAMD_UP);
    expect(fullUp(still.calls)).toBe(false);
  });

  it('refuses a base without the official main and daily, or with signatures of test, and starts nothing', () => {
    const r = deploy({ FAKE_SCAN_DB: '1' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/signatures/);
    expect(r.calls).not.toContain(FRESHCLAM_ONCE);
    expect(r.calls).not.toContain(CLAMD_UP);
    expect(r.calls).not.toContain('docker compose stop stalwart');
    expect(fullUp(r.calls)).toBe(false);
  });

  it('stops the stack when freshclam reaches the Internet outside 443, or clamd reaches it at all', () => {
    const fresh = deploy({ FAKE_SCAN_EGRESS: '0' });
    expect(fresh.status).toBe(1);
    expect(fresh.stderr).toContain('scan-host.sh');
    expect(fresh.calls).toContain('docker compose down');
    const clamd = deploy({ FAKE_CLAMD_EGRESS: '0' });
    expect(clamd.status).toBe(1);
    expect(clamd.stderr).toContain('clamd');
    expect(clamd.calls).toContain('docker compose down');
    expect(deploy().calls).toContain('docker compose exec -T freshclam nc -w 3 1.1.1.1 80');
  });

  it('does not touch the mail steps', () => {
    const r = deploy();
    expect(r.calls.filter((c) => c.includes('mail-'))).toEqual([]);
    const mail = deploy({}, { mail: true });
    expect(mail.status, mail.stderr).toBe(0);
    expect(mail.calls).toContain('scan-host check');
    expect(mail.calls).toContain('mail-host check');
  });
});

describe('deploy.sh and account.sh (D-119)', () => {
  it('installs the catch-up of the accounts once the stack is up and checked', () => {
    const { calls, status, stderr } = deploy();
    expect(status, stderr).toBe(0);
    expect(calls.filter((c) => c.startsWith('account '))).toEqual(['account install']);
    expect(calls.indexOf('account install')).toBeGreaterThan(calls.indexOf(SCAN_BACKFILL));
  });

  it('installs the nightly scan of what is shared once the new images run (D-125)', () => {
    const { calls } = deploy();
    expect(calls.filter((c) => c === 'scan-host install-shared')).toHaveLength(1);
    expect(calls.indexOf('scan-host install-shared')).toBeGreaterThan(calls.indexOf(SCAN_BACKFILL));
    expect(deploy({ NEWGATE_FIREWALL_SKIP: '1' }).calls).not.toContain('scan-host install-shared');
  });

  it('installs the daily measure of the mailboxes, with mail only', () => {
    const { calls, status, stderr } = deploy({}, { mail: true });
    expect(status, stderr).toBe(0);
    expect(calls.filter((c) => c.endsWith('install-space'))).toEqual(['mail-host install-space']);
    expect(calls.indexOf('mail-host install-space')).toBeGreaterThan(
      calls.indexOf('mail-host cert'),
    );
    expect(deploy().calls).not.toContain('mail-host install-space');
    const rehearsed = deploy({ NEWGATE_FIREWALL_SKIP: '1' }, { mail: true });
    expect(rehearsed.calls).not.toContain('mail-host install-space');
  });

  it('brings the mailboxes to their limit, with or without mail (D-120)', () => {
    const list = 'docker compose run --rm -T admin mailbox-limits';
    const set =
      'docker compose exec -T core node apps/core/src/main.ts admin mailbox-limits --stdin';
    for (const options of [{}, { mail: true }]) {
      const { calls, status, stderr } = deploy({}, options);
      expect(status, stderr).toBe(0);
      expect(calls.indexOf(list)).toBeGreaterThan(calls.indexOf(PROBE));
      expect(calls.indexOf(set)).toBeGreaterThan(calls.indexOf(list));
    }
    for (const step of ['admin mailbox-limits', 'mailbox-limits --stdin']) {
      const failed = deploy({ FAKE_FAIL: step });
      expect(failed.status).not.toBe(0);
      expect(failed.stderr).toContain('limites des boîtes');
      expect(failed.calls).not.toContain('docker compose down');
    }
  });

  it('takes the same lock', () => {
    const { deploy: script, account } = loadTemplates();
    expect(script).toMatch(/^exec 8<\.$/m);
    expect(account).toMatch(/^ {2}exec 9<\.$/m);
  });

  it('installs nothing on the host when told so (rehearsal)', () => {
    expect(deploy({ NEWGATE_FIREWALL_SKIP: '1' }).calls).not.toContain('account install');
  });
});
