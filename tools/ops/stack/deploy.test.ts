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
  if (opts.office?.adminEnv !== undefined) {
    writeFileSync(join(secrets, 'newgate-admin.env'), opts.office.adminEnv);
  }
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
  writeFileSync(join(stack, 'mail-host.sh'), FAKE_HOST, { mode: 0o755 });
  writeFileSync(join(stack, 'wal-backup.sh'), FAKE_HOST.replace('mail-host', 'wal-backup'), {
    mode: 0o755,
  });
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
      ...env,
    },
  });
  const calls = readFileSync(log, 'utf8').trim().split('\n');
  return { ...result, calls, root, stack, stacks: join(root, 'stacks') };
}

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
      'docker compose stop stalwart',
      'docker compose --profile setup up -d --wait --wait-timeout 300 stalwart-plan',
      PLAN_APPLY,
      'docker compose --profile setup rm -sf stalwart-plan',
      'docker compose up -d --remove-orphans --wait --wait-timeout 300',
      MEMBERS,
      PROBE,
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
      MAIL_ADDRESSES,
      'docker compose stop stalwart',
      PLAN_APPLY,
      ALIASES_APPLY,
      ZONES,
      'docker compose --profile setup rm -sf stalwart-plan',
      'docker compose up -d --remove-orphans --wait --wait-timeout 300',
      PROBE,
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
      adminEnv:
        'NEWGATE_PG_PASSWORD_DRIVE=x\nNEWGATE_DATABASE_URL_DRIVE=postgres://ng_drive:x@postgres/newgate\n',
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
