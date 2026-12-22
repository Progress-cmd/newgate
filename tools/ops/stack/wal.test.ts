// wal-archive.sh et wal-backup.sh (D-80, D-82) : journaux de Postgres archivés sur place, puis copiés
// vers le dépôt restic, avec docker, restic et systemctl factices.
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  utimesSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { parseInstance } from '../instance.ts';
import { exampleInstance, exampleMailInstance } from './fixtures.ts';
import { loadTemplates, renderStack } from './render.ts';

const ARCHIVE = join(import.meta.dirname, '../../../infra/stack/wal-archive.sh');
const COMMIT = 'a'.repeat(40);
const digest = `sha256:${'b'.repeat(64)}`;
const release = {
  commit: COMMIT,
  digests: { core: digest, worker: digest, web: digest, stalwart: digest },
};
const MAIL = { domains: { primary: 'example.org' }, addresses: {}, outbound: { mode: 'direct' } };
const segment = (n: number, timeline = 1) =>
  `${timeline.toString(16).padStart(8, '0')}00000000${n.toString(16).padStart(8, '0')}`.toUpperCase();

describe('wal-archive.sh', () => {
  function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'ng-wal-'));
    const wal = join(dir, 'wal');
    mkdirSync(wal);
    const source = join(dir, 'segment');
    const archive = (content: string) => {
      writeFileSync(source, content);
      return spawnSync('sh', [ARCHIVE, source, segment(1)], {
        env: { ...process.env, NEWGATE_WAL_DIR: wal },
        encoding: 'utf8',
      });
    };
    return { wal, archive };
  }

  it('compresses the segment and leaves no partial file', () => {
    const { wal, archive } = setup();
    expect(archive('journal').status).toBe(0);
    expect(readdirSync(wal)).toEqual([`${segment(1)}.gz`]);
    expect(gunzipSync(readFileSync(join(wal, `${segment(1)}.gz`))).toString()).toBe('journal');
  });

  it('accepts the same segment again, and never overwrites a different one', () => {
    const { wal, archive } = setup();
    archive('journal');
    expect(archive('journal').status).toBe(0);
    const refused = archive('autre cluster');
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain(segment(1));
    expect(gunzipSync(readFileSync(join(wal, `${segment(1)}.gz`))).toString()).toBe('journal');
  });

  it('fails when the archive directory is missing', () => {
    const { wal, archive } = setup();
    spawnSync('rmdir', [wal]);
    expect(archive('journal').status).not.toBe(0);
  });
});

describe('rendered stack', () => {
  const render = (raw: Record<string, unknown>) =>
    renderStack(parseInstance(raw), release, '2026-12-12', loadTemplates());

  it('archives at least every five minutes, only with mail', () => {
    const files = render(exampleMailInstance(MAIL));
    const compose = parse(files['compose.yaml']) as {
      services: { postgres: { command: string[]; volumes: string[] } };
    };
    const { command, volumes } = compose.services.postgres;
    expect(command[0]).toBe('postgres');
    expect(command).toContain('archive_mode=on');
    expect(command).toContain('archive_timeout=300');
    expect(command).toContain('archive_command=sh /etc/newgate/wal-archive.sh %p %f');
    expect(command).toContain('restore_command=gunzip -c /wal/%f.gz > %p');
    expect(volumes).toContain('/srv/data/newgate/wal:/wal');
    expect(volumes).toContain('./wal-archive.sh:/etc/newgate/wal-archive.sh:ro');
    expect(files['wal-backup.sh']).not.toContain('__NEWGATE_');
    expect(files['README.md']).toContain('sudo ./wal-backup.sh install');

    const without = render(exampleInstance());
    expect(without['wal-backup.sh']).toBeUndefined();
    expect(without['compose.yaml']).not.toContain('archive_');
  });
});

// psql rend FAKE_ARCHIVER (segment en échec) ou, pour pg_is_in_recovery, « f ».
const FAKE_DOCKER = `#!/bin/bash
echo "docker $*" >>"$FAKE_LOG"
case "$*" in
  *pg_control_system*) echo "\${FAKE_SYSTEM:-7001}" ;;
  *pg_last_xact_replay_timestamp*) echo '2026-12-12 18:00:00+00' ;;
  *pg_stat_archiver*) echo "\${FAKE_ARCHIVER:-}" ;;
  *pg_is_in_recovery*) echo f ;;
  *pg_basebackup*) echo base; exit "\${FAKE_BASEBACKUP:-0}" ;;
  *"tar -x"*) cat >"$FAKE_DIR/extracted" ;;
esac
`;
const FAKE_RESTIC = `#!/bin/bash
echo "restic $* [$RESTIC_REPOSITORY]" >>"$FAKE_LOG"
case "$*" in
  *--stdin*) cat >"$FAKE_DIR/stdin"; echo '{"message_type":"status","percent_done":1}'; echo '{"message_type":"summary","files_new":1,"snapshot_id":"0123abcd"}' ;;
  restore*) cp "$FAKE_DIR/saved/"* "$FAKE_WAL/" ;;
  dump*) echo base ;;
esac
exit "\${FAKE_RESTIC:-0}"
`;

function host() {
  const dir = mkdtempSync(join(tmpdir(), 'ng-walhost-'));
  const data = join(dir, 'data');
  const secrets = join(dir, 'secrets');
  const wal = join(data, 'wal');
  const bin = join(dir, 'bin');
  const units = join(dir, 'units');
  for (const d of [wal, join(data, 'postgres'), secrets, bin, units, join(dir, 'saved')])
    mkdirSync(d, { recursive: true });
  const raw = { ...exampleMailInstance(MAIL), paths: { data, secretsDir: secrets } };
  const files = renderStack(parseInstance(raw), release, '2026-12-12', loadTemplates());
  writeFileSync(join(dir, 'wal-backup.sh'), files['wal-backup.sh'] ?? '', { mode: 0o755 });
  writeFileSync(join(secrets, 'restic.env'), 'RESTIC_REPOSITORY=/depot\nRESTIC_PASSWORD=dev-x\n');
  const log = join(dir, 'log');
  writeFileSync(log, '');
  for (const [name, body] of Object.entries({
    docker: FAKE_DOCKER,
    restic: FAKE_RESTIC,
    systemctl: '#!/bin/sh\necho "systemctl $*" >>"$FAKE_LOG"\nexit "${FAKE_SYSTEMCTL:-0}"\n',
    // curl note ses arguments, et ce qu'il lit sur son entrée standard.
    curl: '#!/bin/sh\necho "curl $*" >>"$FAKE_LOG"\ncat >"$FAKE_DIR/curlin"\n',
  }))
    writeFileSync(join(bin, name), body, { mode: 0o755 });
  const run = (command: string | string[], env: Record<string, string> = {}) =>
    spawnSync(join(dir, 'wal-backup.sh'), [command].flat(), {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        FAKE_LOG: log,
        FAKE_DIR: dir,
        FAKE_WAL: wal,
        NEWGATE_HOST_SKIP_ROOT: '1',
        NEWGATE_UNIT_DIR: units,
        ...env,
      },
      encoding: 'utf8',
    });
  const put = (name: string, where = wal) => {
    writeFileSync(join(where, name), gzipSync('x'));
  };
  return { dir, data, wal, units, secrets, run, put, log: () => readFileSync(log, 'utf8') };
}

describe('wal-backup.sh', () => {
  it('base: streams the copy, names it beside the journals, then drops the older ones', () => {
    const h = host();
    for (const n of [1, 2, 3, 4]) h.put(`${segment(n)}.gz`);
    h.put(`${segment(1)}.00000028.backup.gz`);
    h.put(`${segment(3)}.00000028.backup.gz`);
    h.put('00000002.history.gz');
    const result = h.run('base');
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(h.dir, 'stdin'), 'utf8')).toBe('base\n');
    expect(readFileSync(join(h.wal, 'BASE'), 'utf8')).toBe('0123abcd\n');
    expect(
      readdirSync(h.wal)
        .filter((f) => f.endsWith('.gz'))
        .sort(),
    ).toEqual([
      `${segment(3)}.00000028.backup.gz`,
      `${segment(3)}.gz`,
      `${segment(4)}.gz`,
      '00000002.history.gz',
    ]);
    expect(h.log()).toMatch(/restic backup .*--tag newgate-wal.* \[\/depot\]/);
    expect(h.log() + result.stdout + result.stderr).not.toContain('dev-x');
  });

  it('base: a copy cut short is never named, and no journal is dropped', () => {
    const h = host();
    writeFileSync(join(h.wal, 'BASE'), 'ancienne\n');
    h.put(`${segment(1)}.gz`);
    h.put(`${segment(2)}.00000028.backup.gz`);
    expect(h.run('base', { FAKE_BASEBACKUP: '1' }).status).not.toBe(0);
    expect(readFileSync(join(h.wal, 'BASE'), 'utf8')).toBe('ancienne\n');
    expect(existsSync(join(h.wal, `${segment(1)}.gz`))).toBe(true);
  });

  it('wal: copies the journals, starting with a base when there is none', () => {
    const h = host();
    expect(h.run('wal').status).toBe(0);
    expect(h.log()).toContain('pg_basebackup');
    const second = h.run('wal');
    expect(second.status, second.stderr).toBe(0);
    expect(h.log().match(/pg_basebackup/g)).toHaveLength(1);
  });

  it('wal: gives the probe address to curl on its standard input, never in its arguments', () => {
    const h = host();
    const url = 'https://uptime.example.org/api/push/jeton-secret?status=up';
    const result = h.run('wal', { NEWGATE_WAL_PUSH_URL: url });
    expect(result.status, result.stderr).toBe(0);
    const call = h
      .log()
      .split('\n')
      .find((line) => line.startsWith('curl '));
    expect(call, h.log()).toBeDefined();
    expect(call).toMatch(/ -K -/);
    expect(call).not.toContain('jeton-secret');
    expect(readFileSync(join(h.dir, 'curlin'), 'utf8')).toContain(`url = "${url}"`);
  });

  it('wal: refuses a probe address that could add a line to the curl configuration, without calling curl or naming it', () => {
    const h = host();
    for (const bad of [
      'https://uptime.example.org/push/jeton-secret"\noutput = "/tmp/x',
      'https://uptime.example.org/push/jeton-secret"',
    ]) {
      const result = h.run('wal', { NEWGATE_WAL_PUSH_URL: bad });
      expect(result.status, result.stderr).toBe(0);
      expect(h.log(), bad).not.toMatch(/^curl /m);
      expect(result.stdout + result.stderr, bad).not.toContain('jeton-secret');
      expect(result.stdout + result.stderr, bad).not.toContain('uptime.example.org');
      expect(result.stderr, bad).toMatch(/sonde.*refusée/);
    }
  });

  it('wal: fails when Postgres cannot archive, or restic cannot copy', () => {
    const h = host();
    writeFileSync(join(h.wal, 'BASE'), '0123abcd\n');
    const stuck = h.run('wal', { FAKE_ARCHIVER: segment(7) });
    expect(stuck.status).toBe(1);
    expect(stuck.stderr).toContain(segment(7));
    expect(h.run('wal', { FAKE_RESTIC: '3' }).status).not.toBe(0);
  });

  it('takes no base while Postgres does not archive: it could never be restored', () => {
    const h = host();
    for (const command of ['base', 'wal']) {
      const result = h.run(command, { FAKE_ARCHIVER: 'off' });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('deploy.sh');
    }
    expect(h.log()).toContain("current_setting('archive_mode')");
    expect(h.log()).not.toMatch(/pg_basebackup|restic backup/);
    expect(existsSync(join(h.wal, 'BASE'))).toBe(false);
  });

  it('touches nothing when the journals are those of another database', () => {
    const h = host();
    h.put(`${segment(9)}.gz`);
    expect(h.run('base').status).toBe(0);
    h.put(`${segment(1)}.gz`);
    for (const command of ['base', 'wal']) {
      const result = h.run(command, { FAKE_SYSTEM: '7002' });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('autre base');
    }
    expect(existsSync(join(h.wal, `${segment(1)}.gz`))).toBe(true);
    expect(h.log().match(/pg_basebackup/g)).toHaveLength(1);
  });

  it('wal: still copies, but fails, when the daily base no longer works', () => {
    const h = host();
    writeFileSync(join(h.wal, 'BASE'), '0123abcd\n');
    const old = Date.now() / 1000 - 3 * 86_400;
    utimesSync(join(h.wal, 'BASE'), old, old);
    const result = h.run('wal');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('copie complète');
    expect(h.log()).toContain('--tag newgate-wal');
  });

  it('refuses to run without the repository settings', () => {
    const h = host();
    const result = h.run('wal', { NEWGATE_RESTIC_ENV: join(h.dir, 'absent.env') });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('absent.env');
  });

  it('restore: refuses to touch existing data', () => {
    const h = host();
    mkdirSync(join(h.data, 'postgres', '18'));
    const result = h.run('restore');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(join(h.data, 'postgres'));
    expect(h.log()).not.toContain('restic');
  });

  it('restore: takes the journals, then the copy they name, and replays them', () => {
    const h = host();
    writeFileSync(join(h.dir, 'saved', 'BASE'), '89abcdef\n');
    const result = h.run('restore');
    expect(result.status, result.stderr).toBe(0);
    expect(h.log()).toContain(`restic restore latest:${h.wal} --tag newgate-wal --target ${h.wal}`);
    expect(h.log()).toContain('restic dump 89abcdef /newgate-base.tar');
    expect(readFileSync(join(h.dir, 'extracted'), 'utf8')).toBe('base\n');
    expect(h.log()).toContain('recovery.signal');
    expect(h.log()).toContain('docker compose up -d postgres');
    expect(result.stdout).toContain('2026-12-12 18:00:00');
  });

  it('restore: takes an older copy of the journals when asked', () => {
    const h = host();
    writeFileSync(join(h.dir, 'saved', 'BASE'), '89abcdef\n');
    expect(h.run(['restore', 'cafe1234']).status).toBe(0);
    expect(h.log()).toContain(`restic restore cafe1234:${h.wal} `);
    expect(h.log()).toContain('restic snapshots cafe1234');
  });

  it('install: one copy of the journals every five minutes, one base a day', () => {
    const h = host();
    const result = h.run('install');
    expect(result.status, result.stderr).toBe(0);
    const unit = (name: string) => readFileSync(join(h.units, name), 'utf8');
    expect(unit('newgate-wal.timer')).toContain('OnCalendar=*:0/5');
    expect(unit('newgate-wal.service')).toContain('wal-backup.sh wal');
    expect(unit('newgate-base.timer')).toContain('Persistent=true');
    expect(h.log()).toContain('enable --now newgate-wal.timer newgate-base.timer');
    expect(h.run('check').status).toBe(0);
    expect(h.run('check', { FAKE_SYSTEMCTL: '1' }).status).toBe(1);
  });
});
