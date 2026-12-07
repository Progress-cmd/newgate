// Miroir Codeberg (D-41) : poussée de main et des étiquettes, jamais d'autres références.
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from '../devstack/dev-env.ts';

const SCRIPT = join(ROOT, 'tools', 'release', 'mirror.sh');
const TOKEN = 'cb-test-token-0123456789';

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} : ${result.stderr}`);
  return result.stdout.trim();
}

function mirror(cwd: string, env: Record<string, string>) {
  const result = spawnSync('bash', [SCRIPT], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: tmpdir(), GIT_CONFIG_NOSYSTEM: '1', ...env },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/** Un dépôt source (main, une étiquette, une branche de travail) et un dépôt nu cible. */
function fixture(): { source: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), 'newgate-mirror-'));
  const source = join(dir, 'source');
  git(dir, 'init', '-q', '-b', 'main', source);
  git(
    source,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.test',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'un',
  );
  git(source, 'tag', 'v0.0.1');
  git(source, 'branch', 'feat/travail');
  git(dir, 'init', '-q', '--bare', join(dir, 'owner', 'newgate.git'));
  return { source, base: `file://${dir}` };
}

describe('mirror.sh', () => {
  it('skips with a message when CODEBERG_TOKEN is empty', () => {
    const { source } = fixture();
    const result = mirror(source, { CODEBERG_TOKEN: '' });
    expect(result.status).toBe(0);
    expect(result.output).toContain('miroir Codeberg non configuré');
  });

  it.each(['', 'owner', 'a/b;rm -rf /', '../x/y', 'owner/repo/extra'])(
    'rejects the repository %j without printing the token',
    (repository) => {
      const { source } = fixture();
      const result = mirror(source, { CODEBERG_TOKEN: TOKEN, CODEBERG_REPOSITORY: repository });
      expect(result.status).toBe(2);
      expect(result.output).not.toContain(TOKEN);
    },
  );

  it('pushes main and tags only, without printing the token', () => {
    const { source, base } = fixture();
    const result = mirror(source, {
      CODEBERG_TOKEN: TOKEN,
      CODEBERG_REPOSITORY: 'owner/newgate',
      NEWGATE_MIRROR_BASE_URL: base,
    });
    expect(result.output).not.toContain(TOKEN);
    expect(result.status).toBe(0);
    const target = join(base.slice('file://'.length), 'owner', 'newgate.git');
    expect(git(target, 'for-each-ref', '--format=%(refname)').split('\n').sort()).toEqual([
      'refs/heads/main',
      'refs/tags/v0.0.1',
    ]);
  });
});
