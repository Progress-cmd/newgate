import { execFileSync, spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const script = join(import.meta.dirname, 'scan-secrets.sh');
const ALPHANUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const dirs: string[] = [];

function tempDirWith(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'ng-scan-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'config.ts'), content);
  return dir;
}

function fakeGithubToken(): string {
  let s = 'ghp_';
  for (let i = 0; i < 36; i++) s += ALPHANUM.charAt(randomInt(ALPHANUM.length));
  return s;
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('scan-secrets.sh', () => {
  it('detects a secret', () => {
    const dir = tempDirWith(`export const token = '${fakeGithubToken()}';\n`);
    const run = spawnSync('bash', [script, dir], { encoding: 'utf8' });
    expect(run.status).toBe(1);
  });

  it('passes on clean content', () => {
    const dir = tempDirWith('export const a = 1;\n');
    const run = spawnSync('bash', [script, dir], { encoding: 'utf8' });
    expect(run.stderr + run.stdout).not.toMatch(/No such file|Unable to find image/);
    expect(run.status).toBe(0);
  });
});

describe('scan-history.sh', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=dev',
        '-c',
        'user.email=dev@example.org',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd, stdio: 'pipe' },
    );
  /** Un dépôt d'un commit, et une copie de travail (`git worktree`) de ce dépôt. */
  function repoWith(content: string): { repo: string; copy: string } {
    const repo = tempDirWith(content);
    git(repo, 'init', '--quiet');
    git(repo, 'add', '.');
    git(repo, 'commit', '--quiet', '--no-verify', '-m', 'essai');
    const copy = join(tempDirWith(''), 'copie');
    git(repo, 'worktree', 'add', '--quiet', '--detach', copy);
    return { repo, copy };
  }
  const scan = (dir: string) => {
    const run = spawnSync('bash', [join(import.meta.dirname, 'scan-history.sh'), dir], {
      encoding: 'utf8',
    });
    return { status: run.status, said: run.stdout + run.stderr };
  };

  it('finds a secret in the history, from a worktree as from the repository', () => {
    const { repo, copy } = repoWith(`export const token = '${fakeGithubToken()}';\n`);
    for (const dir of [repo, copy]) {
      const { status, said } = scan(dir);
      expect(said, dir).toContain('leaks found: 1');
      expect(status, dir).toBe(1);
    }
  });

  it('passes on a clean history, from a worktree as from the repository', () => {
    const { repo, copy } = repoWith('export const a = 1;\n');
    for (const dir of [repo, copy]) {
      const { status, said } = scan(dir);
      expect(said, dir).toMatch(/\b1 commits scanned/);
      expect(status, dir).toBe(0);
    }
  });

  it('fails when it could read nothing', () => {
    expect(scan(tempDirWith('export const a = 1;\n')).status).not.toBe(0);
  });
});
