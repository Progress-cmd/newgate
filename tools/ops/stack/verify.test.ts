// ops:stack : empreinte de chaque image, signature et attestation cosign vérifiées avant tout rendu.
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { parseInstance } from '../instance.ts';
import { exampleInstance, exampleMailInstance } from './fixtures.ts';
import { runStack } from './cli.ts';
import { STALWART_PIN } from './stalwart.ts';
import { type CommandRunner, identityPattern, OIDC_ISSUER, verifyImages } from './verify.ts';

const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const instance = parseInstance(exampleInstance());
const HEX: Record<string, string> = { core: 'a', worker: 'b', web: 'c', stalwart: 'd' };
const digestOf = (name: string) => `sha256:${(HEX[name] ?? '0').repeat(64)}`;

/** Registre et cosign factices : chaque appel est noté ; `fail` choisit l'appel qui échoue. */
function fakeRunner(fail: (args: readonly string[]) => boolean = () => false) {
  const calls: (readonly string[])[] = [];
  const runner: CommandRunner = (command, args) => {
    calls.push([command, ...args]);
    if (fail(args)) return Promise.resolve({ code: 1, stdout: '', stderr: 'refusé' });
    if (args[0] === 'buildx') {
      const name = /newgate-(\w+):/.exec(args[3] ?? '')?.[1] ?? '';
      return Promise.resolve({ code: 0, stdout: `"${digestOf(name)}"\n`, stderr: '' });
    }
    return Promise.resolve({ code: 0, stdout: '', stderr: '' });
  };
  return { runner, calls };
}

describe('verifyImages', () => {
  it('resolves each image of the commit to its digest, then verifies signature and SBOM', async () => {
    const { runner, calls } = fakeRunner();
    const digests = await verifyImages({ instance, commit: COMMIT, runner });
    expect(digests).toEqual({
      core: digestOf('core'),
      worker: digestOf('worker'),
      web: digestOf('web'),
      stalwart: digestOf('stalwart'),
    });
    const cosign = calls.filter(
      (c) =>
        (c.includes('verify') || c.includes('verify-attestation')) &&
        !c.join(' ').includes('newgate-stalwart'),
    );
    expect(cosign).toHaveLength(6);
    for (const call of cosign) {
      const ref = call.find((a) => a.startsWith('ghcr.io/example/'));
      expect(ref).toMatch(/^ghcr\.io\/example\/newgate-\w+@sha256:[0-9a-f]{64}$/);
      expect(call).toEqual(expect.arrayContaining(['--certificate-oidc-issuer', OIDC_ISSUER]));
      expect(call).toEqual(
        expect.arrayContaining(['--certificate-identity-regexp', identityPattern('example')]),
      );
    }
    expect(calls.filter((c) => c.includes('verify-attestation'))).toHaveLength(4);
    for (const call of calls.filter((c) => c.includes('verify-attestation'))) {
      expect(call).toEqual(expect.arrayContaining(['--type', 'cyclonedx']));
    }
  });

  it('binds each signature to the commit, pushed on main (no rollback to an older signed image)', async () => {
    const { runner, calls } = fakeRunner();
    await verifyImages({ instance, commit: COMMIT, runner });
    for (const call of calls.filter(
      (c) =>
        (c.includes('verify') || c.includes('verify-attestation')) &&
        !c.join(' ').includes('newgate-stalwart'),
    )) {
      expect(call).toEqual(
        expect.arrayContaining([
          '--certificate-github-workflow-sha',
          COMMIT,
          '--certificate-github-workflow-trigger',
          'push',
          '--certificate-github-workflow-ref',
          'refs/heads/main',
        ]),
      );
    }
  });

  it('verifies the pinned Stalwart image with the identity of stalwart.yml and its own commit', async () => {
    const { runner, calls } = fakeRunner();
    await verifyImages({ instance, commit: COMMIT, runner });
    const inspect = calls.find((c) => c[1] === 'buildx' && c.join(' ').includes('stalwart'));
    expect(inspect).toContain(`ghcr.io/example/newgate-stalwart:sha-${STALWART_PIN.commit}`);
    const cosign = calls.filter(
      (c) =>
        (c.includes('verify') || c.includes('verify-attestation')) &&
        c.join(' ').includes('newgate-stalwart'),
    );
    expect(cosign).toHaveLength(2);
    for (const call of cosign) {
      expect(call).toEqual(
        expect.arrayContaining([
          `ghcr.io/example/newgate-stalwart@${digestOf('stalwart')}`,
          '--certificate-identity-regexp',
          identityPattern('example', 'stalwart.yml'),
          '--certificate-github-workflow-sha',
          STALWART_PIN.commit,
        ]),
      );
    }
  });

  it('refuses a tag that does not resolve to a digest', async () => {
    const runner: CommandRunner = () =>
      Promise.resolve({ code: 0, stdout: '"latest"', stderr: '' });
    await expect(verifyImages({ instance, commit: COMMIT, runner })).rejects.toThrow(/empreinte/);
  });

  it('refuses an image whose signature does not verify', async () => {
    const { runner } = fakeRunner(
      (args) => args.includes('verify') && args.join(' ').includes('worker'),
    );
    await expect(verifyImages({ instance, commit: COMMIT, runner })).rejects.toThrow(
      /newgate-worker.*signature/,
    );
  });

  it('refuses a commit that is not a full SHA-1', async () => {
    const { runner } = fakeRunner();
    await expect(verifyImages({ instance, commit: 'main', runner })).rejects.toThrow(/commit/);
  });
});

describe('identityPattern of the Stalwart workflow', () => {
  it('accepts only stalwart.yml on the main branch of the newgate repository', () => {
    const pattern = new RegExp(identityPattern('progress-cmd', 'stalwart.yml'));
    expect(
      pattern.test(
        'https://github.com/Progress-cmd/newgate/.github/workflows/stalwart.yml@refs/heads/main',
      ),
    ).toBe(true);
    expect(
      pattern.test(
        'https://github.com/Progress-cmd/newgate/.github/workflows/ci.yml@refs/heads/main',
      ),
    ).toBe(false);
  });
});

describe('identityPattern', () => {
  const pattern = new RegExp(identityPattern('progress-cmd'));
  it('accepts only the CI workflow of the main branch of the newgate repository', () => {
    expect(
      pattern.test(
        'https://github.com/Progress-cmd/newgate/.github/workflows/ci.yml@refs/heads/main',
      ),
    ).toBe(true);
    for (const other of [
      'https://github.com/Progress-cmd/newgate/.github/workflows/ci.yml@refs/heads/feat/x',
      'https://github.com/evil/newgate/.github/workflows/ci.yml@refs/heads/main',
      'https://github.com/Progress-cmd/newgate-fork/.github/workflows/ci.yml@refs/heads/main',
      'https://github.com/Progress-cmd/newgate/.github/workflows/other.yml@refs/heads/main',
      'https://github.com/Progress-cmd/newgate/.github/workflows/ci.yml@refs/heads/mainx',
      'https://github.com/Progress-cmd/newgateXgithub/workflows/ci.yml@refs/heads/main',
    ]) {
      expect(pattern.test(other), other).toBe(false);
    }
  });
});

describe('runStack', () => {
  function setup(instance = exampleInstance()) {
    const dir = mkdtempSync(join(tmpdir(), 'ng-stack-'));
    const instanceFile = join(dir, 'instance.yaml');
    writeFileSync(instanceFile, stringify(instance));
    return { instanceFile, out: join(dir, 'out') };
  }

  it('writes nothing when a verification fails', async () => {
    const { instanceFile, out } = setup();
    const { runner } = fakeRunner((args) => args.includes('verify-attestation'));
    await expect(
      runStack({ commit: COMMIT, instanceFile, out, runner, today: '2026-12-08' }),
    ).rejects.toThrow();
    expect(existsSync(out)).toBe(false);
  });

  it('writes the rendered stack once everything is verified, scripts executable', async () => {
    const { instanceFile, out } = setup();
    const { runner } = fakeRunner();
    const written = await runStack({
      commit: COMMIT,
      instanceFile,
      out,
      runner,
      today: '2026-12-08',
    });
    expect(written.sort()).toEqual(
      [
        'README.md',
        'account.sh',
        'canary.sh',
        'clamd.conf',
        'compose.yaml',
        'deploy.sh',
        'freshclam.conf',
        'mail-addresses.json',
        'realm-newgate.json',
        'scan-firewall.nft',
        'scan-host.sh',
        'secrets.sh',
        'stalwart-config.json',
        'stalwart-plan.ndjson',
      ].sort(),
    );
    for (const file of written) expect(existsSync(join(out, file))).toBe(true);
  });

  describe('working copy', () => {
    const OTHER = 'f'.repeat(40);
    /** Rend la stack, `git rev-parse HEAD` répondant `head` ; les autres appels sont ceux du registre. */
    async function stackFrom(head: { code: number; stdout: string }) {
      const { instanceFile, out } = setup();
      const { runner } = fakeRunner();
      const warnings: string[] = [];
      await runStack({
        commit: COMMIT,
        instanceFile,
        out,
        today: '2026-12-08',
        runner: (command, args) =>
          command === 'git' ? Promise.resolve({ ...head, stderr: '' }) : runner(command, args),
        warn: (message) => warnings.push(message),
      });
      return { warnings, compose: readFileSync(join(out, 'compose.yaml'), 'utf8') };
    }

    it('says nothing when the commit is the one of the working copy', async () => {
      expect((await stackFrom({ code: 0, stdout: `${COMMIT}\n` })).warnings).toEqual([]);
    });

    it('warns, without refusing nor changing the render, when it is another one', async () => {
      const same = await stackFrom({ code: 0, stdout: `${COMMIT}\n` });
      for (const head of [
        { code: 0, stdout: `${OTHER}\n` },
        { code: 128, stdout: '' },
      ]) {
        const other = await stackFrom(head);
        expect(other.warnings).toHaveLength(1);
        expect(other.warnings[0]).toMatch(/copie de travail/);
        expect(other.warnings[0]).toMatch(/modèles/);
        expect(other.compose).toBe(same.compose);
      }
    });
  });

  it('makes every script executable, those of the mail included', async () => {
    const mail = {
      domains: { primary: 'example.org' },
      addresses: {},
      outbound: { mode: 'direct' },
    };
    const { instanceFile, out } = setup(exampleMailInstance(mail));
    const { runner } = fakeRunner();
    const written = await runStack({
      commit: COMMIT,
      instanceFile,
      out,
      runner,
      today: '2026-12-08',
    });
    const scripts = written.filter((name) => name.endsWith('.sh'));
    expect(scripts).toContain('mail-host.sh');
    expect(scripts).toContain('wal-backup.sh');
    // Antivirus (D-88) : la part de l'hôte et la sonde, sur toute instance.
    expect(scripts).toContain('scan-host.sh');
    expect(scripts).toContain('canary.sh');
    for (const name of written) {
      expect(statSync(join(out, name)).mode & 0o111, name).toBe(name.endsWith('.sh') ? 0o111 : 0);
    }
  });
});
