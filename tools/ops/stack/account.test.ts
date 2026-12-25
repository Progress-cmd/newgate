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
