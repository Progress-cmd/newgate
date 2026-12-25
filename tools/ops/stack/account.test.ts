// account.sh (D-119), lancé avec un docker factice : les deux moitiés de la coupure, dans l'ordre.
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadTemplates } from './render.ts';

const IDS = '11111111-1111-7111-8111-111111111111 22222222-2222-7222-8222-222222222222';

const FAKE_DOCKER = `#!/bin/sh
for arg in "$@"; do printf '[%s]' "$arg" >>"$FAKE_LOG"; done
echo >>"$FAKE_LOG"
case "$*" in
  *" admin mail-suspend --stdin") sed 's/^/entrée /' >>"$FAKE_LOG"; exit "\${FAKE_MAIL:-0}" ;;
  *" admin account-"*) printf '%s' "$FAKE_IDS"; exit "\${FAKE_ADMIN:-0}" ;;
  *" admin mail-"*) exit "\${FAKE_MAIL:-0}" ;;
esac
`;

// Posé tel quel dans la stack (render.test.ts).
const script = loadTemplates().account;

function account(args: string[], env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ng-account-'));
  const bin = join(root, 'bin');
  const log = join(root, 'log');
  mkdirSync(bin);
  writeFileSync(join(bin, 'docker'), FAKE_DOCKER);
  chmodSync(join(bin, 'docker'), 0o755);
  writeFileSync(join(root, 'account.sh'), script);
  const { status, stdout, stderr } = spawnSync('sh', [join(root, 'account.sh'), ...args], {
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH ?? ''}`, FAKE_LOG: log, FAKE_IDS: `${IDS}\n`, ...env },
  });
  const calls = existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n') : [];
  return { status, stdout, stderr, calls };
}

const [TENANT = '', USER = ''] = IDS.split(' ');
const adminCall = (action: string, name: string) =>
  `[compose][run][--rm][-T][admin][account-${action}][--user=${name}]`;
const mailCall = (action: string) =>
  `[compose][exec][-T][core][node][apps/core/src/main.ts][admin][mail-${action}][--tenant][${TENANT}][--user][${USER}][--if-exists]`;

describe('account.sh (D-119)', () => {
  it('disables with the administration container, then has core cut the mail', () => {
    const done = account(['disable', 'alice']);
    expect(done.status, done.stderr).toBe(0);
    expect(done.calls).toEqual([adminCall('disable', 'alice'), mailCall('suspend')]);
    expect(done.stdout).toContain('coupé');
  });

  it('enables in the same order', () => {
    const done = account(['enable', 'alice']);
    expect(done.status, done.stderr).toBe(0);
    expect(done.calls).toEqual([adminCall('enable', 'alice'), mailCall('resume')]);
  });

  it('still cuts the mail when the first half is incomplete, and fails', () => {
    const done = account(['disable', 'alice'], { FAKE_ADMIN: '1' });
    expect(done.status).toBe(1);
    expect(done.calls).toHaveLength(2);
    expect(done.stderr).toContain('relancer');
    expect(done.stdout).not.toContain('coupé');
  });

  it('fails when the mail is not cut, saying what still works on the devices', () => {
    const done = account(['disable', 'alice'], { FAKE_MAIL: '1' });
    expect(done.status).toBe(1);
    expect(done.stderr).toContain('appareils');
    expect(done.stderr).toContain('relancer');
  });

  it('opens no mail when the account is not enabled', () => {
    const done = account(['enable', 'alice'], { FAKE_ADMIN: '1' });
    expect(done.status).toBe(1);
    expect(done.calls).toEqual([adminCall('enable', 'alice')]);
  });

  it('has no mail to cut for a person without a NewGate account', () => {
    const done = account(['disable', 'alice'], { FAKE_IDS: '' });
    expect(done.status, done.stderr).toBe(0);
    expect(done.calls).toHaveLength(1);
  });

  it('confirms nothing when the first half fails without naming an account', () => {
    const done = account(['disable', 'alice'], { FAKE_ADMIN: '1', FAKE_IDS: '' });
    expect(done.status).toBe(1);
    expect(done.calls).toHaveLength(1);
    expect(done.stderr).toContain('mail, agenda et contacts non coupés');
  });

  it('waits for another account.sh to finish', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ng-account-lock-'));
    const log = join(root, 'log');
    // Premier appel lent : le second ne doit commencer qu'après ses deux moitiés.
    writeFileSync(join(root, 'docker'), `#!/bin/sh\nsleep 0.3\n${FAKE_DOCKER}`);
    chmodSync(join(root, 'docker'), 0o755);
    writeFileSync(join(root, 'account.sh'), script);
    const start = (action: string) =>
      new Promise((resolve) => {
        spawn('sh', [join(root, 'account.sh'), action, 'alice'], {
          env: { PATH: `${root}:${process.env.PATH ?? ''}`, FAKE_LOG: log, FAKE_IDS: IDS },
        }).on('close', resolve);
      });
    expect(await Promise.all([start('disable'), start('enable')])).toEqual([0, 0]);
    const order = readFileSync(log, 'utf8').match(/account-\w+|mail-\w+/g);
    const disable = ['account-disable', 'mail-suspend'];
    const enable = ['account-enable', 'mail-resume'];
    expect([
      [...disable, ...enable],
      [...enable, ...disable],
    ]).toContainEqual(order);
  });

  it('refuses an answer that is not two identifiers', () => {
    const done = account(['disable', 'alice'], { FAKE_IDS: `--tenant ${USER}\n` });
    expect(done.status).toBe(1);
    expect(done.calls).toHaveLength(1);
  });

  it('starts nothing without an action and a name', () => {
    for (const args of [
      [],
      ['disable'],
      ['delete', 'alice'],
      ['disable', 'alice', 'bob'],
      ['disable', ''],
    ]) {
      const done = account(args);
      expect(done.status).toBe(2);
      expect(done.calls).toEqual([]);
      expect(done.stderr).toContain('usage');
    }
  });

  it('gives a name as one argument, whatever it holds', () => {
    expect(account(['disable', '-x $(id)']).calls[0]).toBe(adminCall('disable', '-x $(id)'));
  });
});

describe('account.sh sync (D-119)', () => {
  const sync = '[compose][run][--rm][-T][admin][account-sync]';
  const cut =
    '[compose][exec][-T][core][node][apps/core/src/main.ts][admin][mail-suspend][--stdin]';

  it('gives core the accounts whose mail is left to cut', () => {
    const done = account(['sync'], { FAKE_IDS: `${IDS}\n${USER} ${TENANT}\n` });
    expect(done.status, done.stderr).toBe(0);
    expect(done.calls).toEqual([sync, cut, `entrée ${IDS}`, `entrée ${USER} ${TENANT}`]);
  });

  it('does not wake core when there is nothing to cut', () => {
    const done = account(['sync'], { FAKE_IDS: '' });
    expect(done.status, done.stderr).toBe(0);
    expect(done.calls).toEqual([sync]);
    expect(done.stdout).toBe('');
  });

  it('cuts what is named even when Keycloak did not answer, and fails', () => {
    const done = account(['sync'], { FAKE_ADMIN: '1' });
    expect(done.status).toBe(1);
    expect(done.calls).toContain(cut);
  });

  it('fails when core did not cut everything', () => {
    expect(account(['sync'], { FAKE_MAIL: '1' }).status).toBe(1);
  });

  it('refuses an answer that is not identifiers', () => {
    const done = account(['sync'], { FAKE_IDS: `${IDS}\n--all\n` });
    expect(done.status).toBe(1);
    expect(done.calls).toEqual([sync]);
  });

  it('lets a deployment or another command pass, and comes back later', () => {
    const root = mkdtempSync(join(tmpdir(), 'ng-account-busy-'));
    writeFileSync(join(root, 'account.sh'), script);
    // Verrou tenu par un autre, comme deploy.sh ; docker absent : un appel échouerait.
    const { status, stdout } = spawnSync(
      'sh',
      // Le fichier remplacé entre-temps, comme par git : le verrou tient toujours.
      ['-c', 'exec 8<.; flock 8; cp account.sh n; mv n account.sh; sh ./account.sh sync 8<&-'],
      { cwd: root, encoding: 'utf8' },
    );
    expect(status).toBe(0);
    expect(stdout).toContain('en cours');
  });
});

describe('account.sh install (D-119)', () => {
  it('writes the timer, every 15 minutes, apart from the antivirus one', () => {
    const root = mkdtempSync(join(tmpdir(), 'ng-account-units-'));
    const log = join(root, 'log');
    writeFileSync(join(root, 'systemctl'), `#!/bin/sh\necho "systemctl $*" >>"${log}"\n`);
    chmodSync(join(root, 'systemctl'), 0o755);
    writeFileSync(join(root, 'account.sh'), script);
    const { status, stderr } = spawnSync('sh', [join(root, 'account.sh'), 'install'], {
      encoding: 'utf8',
      env: { PATH: `${root}:${process.env.PATH ?? ''}`, NEWGATE_UNIT_DIR: root },
    });
    expect(status, stderr).toBe(0);
    const service = readFileSync(join(root, 'newgate-account-sync.service'), 'utf8');
    expect(service).toContain(`ExecStart=/bin/sh ${root}/account.sh sync`);
    expect(service).toContain('TimeoutStartSec=10min');
    expect(readFileSync(join(root, 'newgate-account-sync.timer'), 'utf8')).toContain(
      'OnCalendar=*:7/15',
    );
    expect(readFileSync(log, 'utf8')).toBe(
      'systemctl daemon-reload\nsystemctl enable --now newgate-account-sync.timer\n',
    );
  });
});
