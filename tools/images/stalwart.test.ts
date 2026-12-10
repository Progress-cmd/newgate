// Image newgate-stalwart (D-59) : Stalwart compilé depuis un commit épinglé, sans la fonction
// Cargo `enterprise` (code sous licence SEL, « source available », exclu par D-18).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from '../devstack/dev-env.ts';
import { parseStalwartVersion, selectImages } from './images.ts';

const dockerfile = readFileSync(join(ROOT, 'infra/docker/stalwart.Dockerfile'), 'utf8');
const lines = dockerfile.split('\n');

describe('infra/stalwart/VERSION', () => {
  it('pins Stalwart and its CLI by tag and full commit', () => {
    const version = parseStalwartVersion(
      readFileSync(join(ROOT, 'infra/stalwart/VERSION'), 'utf8'),
    );
    expect(version.STALWART_TAG).toMatch(/^v1\.\d+\.\d+$/);
    expect(version.STALWART_COMMIT).toMatch(/^[0-9a-f]{40}$/);
    expect(version.CLI_TAG).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(version.CLI_COMMIT).toMatch(/^[0-9a-f]{40}$/);
  });

  it('pins the spam filter rules by tag, commit and digests (F24, D-78)', () => {
    const version = parseStalwartVersion(
      readFileSync(join(ROOT, 'infra/stalwart/VERSION'), 'utf8'),
    );
    expect(version.SPAM_RULES_TAG).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(version.SPAM_RULES_COMMIT).toMatch(/^[0-9a-f]{40}$/);
    expect(version.SPAM_RULES_GZ_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(version.SPAM_RULES_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects a missing key, a short commit or an unknown key', () => {
    const ok = [
      'STALWART_TAG=v1.2.4',
      `STALWART_COMMIT=${'a'.repeat(40)}`,
      'CLI_TAG=v2.0.1',
      `CLI_COMMIT=${'b'.repeat(40)}`,
      'SPAM_RULES_TAG=v3.0.5',
      `SPAM_RULES_COMMIT=${'c'.repeat(40)}`,
      `SPAM_RULES_GZ_SHA256=${'d'.repeat(64)}`,
      `SPAM_RULES_SHA256=${'e'.repeat(64)}`,
      '',
    ].join('\n');
    expect(() => parseStalwartVersion(ok)).not.toThrow();
    expect(() => parseStalwartVersion(ok.replace(/CLI_TAG=.*\n/, ''))).toThrow('CLI_TAG');
    expect(() => parseStalwartVersion(ok.replace('a'.repeat(40), 'abc'))).toThrow(
      'STALWART_COMMIT',
    );
    expect(() => parseStalwartVersion(`${ok}EXTRA=1\n`)).toThrow('EXTRA');
    expect(() => parseStalwartVersion(ok.replace('d'.repeat(64), 'd'.repeat(63)))).toThrow(
      'SPAM_RULES_GZ_SHA256',
    );
  });
});

describe('infra/docker/stalwart.Dockerfile', () => {
  it('fetches the upstream sources by commit and checks what it got', () => {
    expect(dockerfile).toMatch(/^ARG STALWART_COMMIT$/m);
    expect(dockerfile).toMatch(/^ARG CLI_COMMIT$/m);
    expect(dockerfile).toMatch(/git fetch --depth 1 origin "\$STALWART_COMMIT"/);
    expect(dockerfile).toMatch(/test "\$\(git rev-parse HEAD\)" = "\$STALWART_COMMIT"/);
    expect(dockerfile).not.toMatch(/--branch|git clone/);
  });

  it('builds Stalwart without default features and never with enterprise', () => {
    const builds = lines.filter((line) => /cargo (build|chef cook)/.test(line));
    expect(builds.length).toBeGreaterThan(0);
    for (const line of builds) {
      expect(line).toContain('--no-default-features');
    }
    expect(dockerfile).toMatch(/^ARG STALWART_FEATURES="postgres keep"$/m);
    // Garde : l'arbre des fonctions résolues ne contient aucune fonction enterprise.
    // Un cargo tree en échec ne doit pas passer pour un arbre sans enterprise : fichier non vide.
    expect(dockerfile).toMatch(
      /cargo tree [^\n]*-e features[^\n]*> \/tmp\/features && test -s \/tmp\/features && ! grep -q enterprise \/tmp\/features/,
    );
  });

  it('pins every base image by digest', () => {
    const froms = lines.filter((line) => line.startsWith('FROM '));
    expect(froms.length).toBeGreaterThanOrEqual(2);
    for (const line of froms) expect(line).toMatch(/@sha256:[0-9a-f]{64}( AS \w+)?$/);
  });

  it('bounds the memory of the release build (thin LTO, several codegen units, few jobs)', () => {
    // Le profil amont (LTO complète, codegen-units = 1) dépasse la mémoire d'un poste de 14 Gio.
    expect(dockerfile).toMatch(/^ENV CARGO_PROFILE_RELEASE_LTO=thin$/m);
    expect(dockerfile).toMatch(/^ENV CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16$/m);
    expect(dockerfile).toMatch(/^ENV CARGO_BUILD_JOBS=\$\{CARGO_BUILD_JOBS\}$/m);
  });

  it('fetches the spam rules release by tag, checks its digest, and ships it decompressed', () => {
    // Règles antispam locales (F24) : aucune requête sortante pour les obtenir (D-78).
    expect(dockerfile).toMatch(/^ARG SPAM_RULES_TAG$/m);
    expect(dockerfile).toMatch(/^ARG SPAM_RULES_GZ_SHA256$/m);
    expect(dockerfile).toMatch(
      /releases\/download\/\$\{?SPAM_RULES_TAG\}?\/spam-filter-rules\.json\.gz/,
    );
    expect(dockerfile).toMatch(/echo "\$\{?SPAM_RULES_GZ_SHA256\}? {2}[^"]+" \| sha256sum -c -/);
    expect(dockerfile).toMatch(/test "\$\(git rev-parse HEAD\)" = "\$SPAM_RULES_COMMIT"/);
    const final = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
    expect(final).toMatch(
      /^COPY --from=\w+ \S*spam-filter-rules\.json \/usr\/share\/stalwart\/spam-filter-rules\.json$/m,
    );
    expect(final).toMatch(/LICENSE-MIT/);
    expect(final).toMatch(/LICENSE-APACHE/);
  });

  it('gives stalwart-cli a writable cache although the user has no home', () => {
    // Le CLI garde le schéma de l'API dans son cache ; sans lui, `apply` échoue (EACCES).
    const final = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
    expect(final).toMatch(/^ENV XDG_CACHE_HOME=\/tmp\/\S+$/m);
  });

  it('runs as a non-root user in the final stage', () => {
    const users = lines.filter((line) => line.startsWith('USER '));
    expect(users.at(-1)).toBe('USER 2000:2000');
  });
});

describe('selectImages', () => {
  it('leaves the slow Stalwart build out unless it is named', () => {
    expect(selectImages([]).map((image) => image.name)).toEqual(['core', 'worker', 'web']);
    const [stalwart] = selectImages(['stalwart']);
    expect(stalwart?.dockerfile).toBe('infra/docker/stalwart.Dockerfile');
    expect(stalwart?.buildArgs.STALWART_COMMIT).toMatch(/^[0-9a-f]{40}$/);
    expect(stalwart?.buildArgs.CLI_COMMIT).toMatch(/^[0-9a-f]{40}$/);
    expect(stalwart?.buildArgs.SPAM_RULES_TAG).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(stalwart?.buildArgs.SPAM_RULES_COMMIT).toMatch(/^[0-9a-f]{40}$/);
    expect(stalwart?.buildArgs.SPAM_RULES_GZ_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });
});
