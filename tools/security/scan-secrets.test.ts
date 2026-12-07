import { spawnSync } from 'node:child_process';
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
