import { describe, expect, it } from 'vitest';
import { attestCommands, digestFor, pushCommands, releaseTargets, withRetries } from './plan.ts';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const DIGEST = `sha256:${'e'.repeat(64)}`;

describe('releaseTargets', () => {
  it('tags each image with sha and main under the lowercased owner', () => {
    const targets = releaseTargets({ repository: 'Francis-X/newgate', sha: SHA });
    expect(targets.map((target) => target.image)).toEqual(['core', 'worker', 'web']);
    expect(targets[0]).toEqual({
      image: 'core',
      repo: 'ghcr.io/francis-x/newgate-core',
      tags: [`ghcr.io/francis-x/newgate-core:sha-${SHA}`, 'ghcr.io/francis-x/newgate-core:main'],
    });
  });

  it.each(['a/b;rm -rf /', '../x', 'owner', 'owner/repo/extra', 'own er/repo', ''])(
    'rejects the repository %j',
    (repository) => {
      expect(() => releaseTargets({ repository, sha: SHA })).toThrow('dépôt invalide');
    },
  );

  it('publishes only the images it is asked for, the slow Stalwart build never by default', () => {
    const targets = releaseTargets({ repository: 'o/newgate', sha: SHA, images: ['stalwart'] });
    expect(targets.map((target) => target.repo)).toEqual(['ghcr.io/o/newgate-stalwart']);
    expect(releaseTargets({ repository: 'o/newgate', sha: SHA }).map((t) => t.image)).not.toContain(
      'stalwart',
    );
  });

  it.each([SHA.slice(1), `${SHA}0`, SHA.toUpperCase(), 'main'])('rejects the sha %j', (sha) => {
    expect(() => releaseTargets({ repository: 'o/r', sha })).toThrow('commit invalide');
  });
});

describe('pushCommands', () => {
  it('tags the local image then pushes every tag', () => {
    const [target] = releaseTargets({ repository: 'o/newgate', sha: SHA });
    if (target === undefined) throw new Error('no target');
    expect(pushCommands(target)).toEqual([
      ['docker', 'tag', 'newgate-core:local', `ghcr.io/o/newgate-core:sha-${SHA}`],
      ['docker', 'tag', 'newgate-core:local', 'ghcr.io/o/newgate-core:main'],
      ['docker', 'push', `ghcr.io/o/newgate-core:sha-${SHA}`],
      ['docker', 'push', 'ghcr.io/o/newgate-core:main'],
    ]);
  });
});

describe('digestFor', () => {
  it('picks the digest of the pushed repository', () => {
    expect(
      digestFor(
        ['ghcr.io/other/x@sha256:' + 'a'.repeat(64), `ghcr.io/o/newgate-core@${DIGEST}`],
        'ghcr.io/o/newgate-core',
      ),
    ).toBe(DIGEST);
  });

  it('fails when the repository was not pushed', () => {
    expect(() => digestFor([], 'ghcr.io/o/newgate-core')).toThrow('empreinte introuvable');
  });

  it('rejects a malformed digest', () => {
    expect(() =>
      digestFor(['ghcr.io/o/newgate-core@sha256:abc'], 'ghcr.io/o/newgate-core'),
    ).toThrow('empreinte introuvable');
  });
});

describe('attestCommands', () => {
  const [target] = releaseTargets({ repository: 'o/newgate', sha: SHA });
  if (target === undefined) throw new Error('no target');
  const commands = attestCommands(target, DIGEST, {
    dockerConfig: '/home/runner/.docker/config.json',
    sbomDir: '/tmp/sbom',
    user: '1001:118',
  });

  it('orders sbom → sign → attest', () => {
    expect(commands.map((command) => command.step)).toEqual(['sbom', 'sign', 'attest']);
  });

  it('signs and attests by digest, never by tag', () => {
    const ref = `ghcr.io/o/newgate-core@${DIGEST}`;
    for (const command of commands) {
      expect(command.args).toContain(command.step === 'sbom' ? `registry:${ref}` : ref);
      expect(command.args.join(' ')).not.toMatch(/:(main|sha-[0-9a-f]{40})\b/);
    }
  });

  it('attests the sbom as cyclonedx without confirmation prompt', () => {
    const attest = commands.find((command) => command.step === 'attest');
    expect(attest?.args).toEqual(
      expect.arrayContaining([
        'attest',
        '--yes',
        '--type',
        'cyclonedx',
        '--predicate',
        '/sbom/core.cdx.json',
      ]),
    );
  });

  it('passes the GitHub OIDC variables by name only, never their values', () => {
    const sign = commands.find((command) => command.step === 'sign');
    expect(sign?.args).toEqual(
      expect.arrayContaining([
        '-e',
        'ACTIONS_ID_TOKEN_REQUEST_URL',
        '-e',
        'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
      ]),
    );
  });

  it('runs the tools as the host user, to read the registry credentials', () => {
    for (const command of commands) {
      expect(command.args.slice(0, 4)).toEqual(['run', '--rm', '-u', '1001:118']);
    }
  });

  it('mounts the registry credentials with --mount, which never creates a missing file', () => {
    for (const command of commands) {
      expect(command.args).toContain(
        'type=bind,source=/home/runner/.docker/config.json,target=/config/config.json,readonly',
      );
      expect(command.args.some((arg) => arg.includes('/home/runner/.docker/config.json:'))).toBe(
        false,
      );
    }
  });

  it('gives the tools a writable /tmp', () => {
    for (const command of commands) {
      expect(command.args).toEqual(expect.arrayContaining(['--tmpfs', '/tmp:mode=1777']));
    }
  });

  it('runs pinned tool images', () => {
    for (const command of commands) {
      expect(command.args.some((arg) => /@sha256:[0-9a-f]{64}$/.test(arg))).toBe(true);
    }
  });

  it('rejects a malformed digest', () => {
    expect(() =>
      attestCommands(target, 'sha256:abc', { dockerConfig: '/x', sbomDir: '/y', user: '1:1' }),
    ).toThrow('empreinte invalide');
  });
});

describe('withRetries', () => {
  function failing(times: number) {
    const state = { calls: 0, waits: [] as number[] };
    const action = () => {
      state.calls += 1;
      if (state.calls <= times) throw new Error(`échec ${String(state.calls)}`);
    };
    return { state, action, wait: (seconds: number) => state.waits.push(seconds) };
  }

  it('does not wait when the first attempt succeeds', () => {
    const { state, action, wait } = failing(0);
    withRetries(action, [10, 30], wait);
    expect(state).toEqual({ calls: 1, waits: [] });
  });

  it('retries after each delay until the action succeeds', () => {
    const { state, action, wait } = failing(2);
    withRetries(action, [10, 30, 60], wait);
    expect(state).toEqual({ calls: 3, waits: [10, 30] });
  });

  it('throws the last error once the delays are exhausted', () => {
    const { state, action, wait } = failing(9);
    expect(() => {
      withRetries(action, [10, 30], wait);
    }).toThrow('échec 3');
    expect(state).toEqual({ calls: 3, waits: [10, 30] });
  });
});
