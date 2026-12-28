import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { E2E_PARTS, OFFICE_PARTS } from '../../apps/web/e2e/parts.ts';
import { ROOT } from '../devstack/dev-env.ts';
import { REHEARSAL_PARTS } from '../ops/rehearsal/parts.ts';
import { checkWorkflow } from './workflows.ts';

const SHA = 'a'.repeat(40);

/** Un workflow valide, à dégrader cas par cas. */
function workflow(
  overrides: { on?: string; permissions?: string | null; steps?: string } = {},
): string {
  const permissions =
    overrides.permissions === null ? '' : `permissions: ${overrides.permissions ?? '{}'}\n`;
  return `name: ci
on: ${overrides.on ?? '{ pull_request: {}, push: { branches: [main] } }'}
${permissions}jobs:
  check:
    runs-on: ubuntu-24.04
    permissions:
      contents: read
    steps:
${
  overrides.steps ??
  `      - uses: actions/checkout@${SHA} # v5.0.0
        with:
          persist-credentials: false
      - run: pnpm install --frozen-lockfile
      - run: pnpm check`
}
`;
}

function rules(source: string): string[] {
  return checkWorkflow(source, 'ci.yml').map((issue) => issue.rule);
}

describe('checkWorkflow', () => {
  it('accepts a portable, pinned, least-privilege workflow', () => {
    expect(checkWorkflow(workflow(), 'ci.yml')).toEqual([]);
  });

  it('rejects actions pinned by tag or branch', () => {
    const steps = `      - uses: actions/setup-node@v5
      - uses: pnpm/action-setup@main`;
    expect(rules(workflow({ steps }))).toEqual(['unpinned-action', 'unpinned-action']);
  });

  it('accepts local actions and docker images pinned by digest only', () => {
    expect(rules(workflow({ steps: `      - uses: ./.github/actions/setup` }))).toEqual([]);
    expect(rules(workflow({ steps: `      - uses: docker://alpine:3` }))).toEqual([
      'unpinned-action',
    ]);
    expect(
      rules(workflow({ steps: `      - uses: docker://alpine@sha256:${'b'.repeat(64)}` })),
    ).toEqual([]);
  });

  it.each([
    'npm test',
    'docker build .',
    'curl https://example.test | sh',
    'pnpm exec rm -rf /',
    'pnpm dlx x',
    'pnpm exec playwright install --with-deps chromium',
  ])('rejects the non-portable run step %j', (command) => {
    expect(rules(workflow({ steps: `      - run: ${command}` }))).toEqual(['non-portable-run']);
  });

  it.each([
    'pnpm check',
    'pnpm install --frozen-lockfile',
    'pnpm images:build',
    'bash tools/release/mirror.sh',
  ])('accepts the portable run step %j', (command) => {
    expect(rules(workflow({ steps: `      - run: ${command}` }))).toEqual([]);
  });

  it('checks every line of a multi-line run step', () => {
    const steps = `      - run: |
          pnpm check
          npm publish`;
    expect(rules(workflow({ steps }))).toEqual(['non-portable-run']);
  });

  it.each(['pull_request_target', 'workflow_run', '[push, pull_request_target]'])(
    'rejects the %s trigger',
    (on) => {
      expect(rules(workflow({ on }))).toContain('forbidden-trigger');
    },
  );

  it('rejects a workflow without top-level permissions', () => {
    expect(rules(workflow({ permissions: null }))).toEqual(['missing-permissions']);
  });

  it.each([
    '${{ github.event.pull_request.title }}',
    '${{ github.head_ref }}',
    '${{ secrets.TOKEN }}',
  ])('rejects the expression %s inside run', (expression) => {
    expect(rules(workflow({ steps: `      - run: pnpm check ${expression}` }))).toContain(
      'event-interpolation',
    );
  });

  it('rejects checkout without persist-credentials: false', () => {
    expect(rules(workflow({ steps: `      - uses: actions/checkout@${SHA}` }))).toEqual([
      'persisted-credentials',
    ]);
  });

  it('rejects write permissions at the workflow level', () => {
    expect(rules(workflow({ permissions: '{ contents: write }' }))).toEqual(['unguarded-write']);
    expect(rules(workflow({ permissions: 'write-all' }))).toEqual(['unguarded-write']);
  });

  it('rejects job write permissions unless the job only runs on push to main', () => {
    const job = (condition: string) => `name: ci
on: { pull_request: {}, push: { branches: [main] } }
permissions: {}
jobs:
  publish:
    runs-on: ubuntu-24.04
${condition}    permissions:
      contents: read
      packages: write
    steps:
      - run: pnpm images:publish
`;
    expect(rules(job(''))).toEqual(['unguarded-write']);
    expect(rules(job("    if: github.event_name == 'push'\n"))).toEqual(['unguarded-write']);
    expect(
      rules(job("    if: github.event_name == 'push' && github.ref == 'refs/heads/main'\n")),
    ).toEqual([]);
  });

  it('rejects a pnpm script that the root package.json does not define', () => {
    const scripts = ['check', 'e2e:install'];
    const steps = `      - run: pnpm e2e:install
      - run: pnpm playwright install
      - run: pnpm install --frozen-lockfile`;
    expect(checkWorkflow(workflow({ steps }), 'ci.yml', scripts)).toEqual([
      { file: 'ci.yml', job: 'check', rule: 'unknown-script', detail: 'pnpm playwright install' },
    ]);
  });

  it('names the job and the file in each issue', () => {
    expect(checkWorkflow(workflow({ steps: '      - run: npm test' }), 'ci.yml')).toEqual([
      { file: 'ci.yml', job: 'check', rule: 'non-portable-run', detail: 'npm test' },
    ]);
  });
});

describe('repository workflows', () => {
  const dir = join(ROOT, '.github', 'workflows');
  const files = existsSync(dir) ? readdirSync(dir).filter((file) => /\.ya?ml$/.test(file)) : [];

  it('exist', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it('publish job has id-token and packages write only on push to main', () => {
    const doc = parse(readFileSync(join(dir, 'ci.yml'), 'utf8')) as {
      jobs: Record<string, { if?: string; permissions?: Record<string, string> }>;
    };
    expect(doc.jobs.publish?.permissions).toEqual({
      contents: 'read',
      packages: 'write',
      'id-token': 'write',
    });
    expect(doc.jobs.publish?.if).toBe(
      "github.event_name == 'push' && github.ref == 'refs/heads/main'",
    );
    const writers = Object.entries(doc.jobs)
      .filter(([, job]) => Object.values(job.permissions ?? {}).includes('write'))
      .map(([name]) => name);
    expect(writers).toEqual(['publish']);
  });

  it('runs the mail world on every PR and on main, and publishes only after it', () => {
    const doc = parse(readFileSync(join(dir, 'ci.yml'), 'utf8')) as {
      jobs: Record<
        string,
        {
          if?: string;
          needs?: string[];
          permissions?: Record<string, string>;
          steps: { run?: string }[];
        }
      >;
    };
    const mail = doc.jobs.mail;
    expect(mail?.if).toBeUndefined();
    expect(mail?.permissions).toEqual({ contents: 'read' });
    expect((mail?.steps ?? []).map((step) => step.run).filter(Boolean)).toContain('pnpm test:mail');
    expect(doc.jobs.publish?.needs).toContain('mail');
  });

  interface PartedJob {
    name?: string;
    if?: string;
    needs?: string[];
    permissions?: Record<string, string>;
    'timeout-minutes'?: number;
    strategy?: {
      'fail-fast'?: boolean;
      matrix?: { part?: string[]; include?: Record<string, string>[] };
    };
    steps: { run?: string; env?: Record<string, string>; 'timeout-minutes'?: number }[];
  }
  const jobs = () =>
    (parse(readFileSync(join(dir, 'ci.yml'), 'utf8')) as { jobs: Record<string, PartedJob> }).jobs;
  const runsOf = (job: PartedJob | undefined) =>
    (job?.steps ?? []).map((step) => step.run).filter(Boolean);

  it.each([
    ['e2e', ['e2e-part'], 'e2e-part', 'pnpm e2e', 'E2E_PART', Object.keys(E2E_PARTS)],
    [
      'office',
      ['wopi', 'office-part'],
      'office-part',
      'pnpm e2e:office',
      'E2E_PART',
      Object.keys(OFFICE_PARTS),
    ],
    [
      'restore',
      ['restore-part'],
      'restore-part',
      'pnpm ops:rehearse',
      'NEWGATE_REHEARSAL_PART',
      REHEARSAL_PARTS,
    ],
  ] as const)(
    'runs %s in parallel parts, and the required job fails unless all of them pass',
    (required, needs, parted, script, variable, parts) => {
      const all = jobs();
      const gate = all[required];
      expect(gate?.name).toBe(required);
      expect(gate?.needs).toEqual(needs);
      // Sans `always()`, un morceau en échec ferait sauter la tâche, et GitHub compte « sauté » comme réussi.
      expect(gate?.if).toBe('always()');
      const check = gate?.steps.find((step) => step.run === 'bash tools/ci/all-passed.sh');
      expect(check?.env).toEqual({ RESULTS: "${{ join(needs.*.result, ' ') }}" });
      expect(all.publish?.needs).toContain(required);

      const part = all[parted];
      expect(part?.if).toBeUndefined();
      expect(part?.permissions).toEqual({ contents: 'read' });
      expect(part?.strategy?.['fail-fast']).toBe(false);
      expect(part?.strategy?.matrix?.part).toEqual(parts);
      const run = part?.steps.find((step) => step.run === script);
      expect(run?.env).toEqual({ [variable]: '${{ matrix.part }}' });
    },
  );

  it('installs in each e2e part the browsers of its projects, and no other', async () => {
    const part = jobs()['e2e-part'];
    const install = part?.steps.find((step) => step.run === 'pnpm e2e:install');
    expect(install?.env).toEqual({ E2E_BROWSERS: '${{ matrix.browsers }}' });
    const told = Object.fromEntries(
      (part?.strategy?.matrix?.include ?? []).map((line) => [line.part ?? '', line.browsers]),
    );
    const wanted: Record<string, string> = {};
    vi.stubEnv('CI', 'true');
    try {
      for (const name of Object.keys(E2E_PARTS)) {
        vi.stubEnv('E2E_PART', name);
        vi.resetModules();
        const loaded: unknown = await import('../../apps/web/playwright.config.ts');
        const { default: config } = loaded as {
          default: { projects?: { use?: { browserName?: string; defaultBrowserType?: string } }[] };
        };
        const browsers = (config.projects ?? []).map(
          ({ use }) => use?.browserName ?? use?.defaultBrowserType,
        );
        wanted[name] = [...new Set(browsers)].sort().join(' ');
      }
    } finally {
      vi.unstubAllEnvs();
    }
    expect(told).toEqual(wanted);
  });

  it.each([
    ['success', 0],
    ['success success', 0],
    ['success failure', 1],
    ['cancelled success', 1],
    ['skipped', 1],
    ['', 1],
  ])('the gate of the parts, given « %s », exits with %i', (results, status) => {
    const gate = spawnSync('bash', [join(ROOT, 'tools', 'ci', 'all-passed.sh')], {
      env: { ...process.env, RESULTS: results },
    });
    expect(gate.status).toBe(status);
  });

  it('runs the WOPI validator and the real editor on every PR', () => {
    const all = jobs();
    expect(all.wopi?.if).toBeUndefined();
    expect(all.wopi?.permissions).toEqual({ contents: 'read' });
    expect(runsOf(all.wopi)).toEqual(['pnpm install --frozen-lockfile', 'pnpm test:office']);
    const office = all['office-part'];
    expect(office?.['timeout-minutes']).toBe(35);
    expect(runsOf(office)).toEqual([
      'pnpm install --frozen-lockfile',
      'pnpm dev:infra',
      'pnpm dev:office',
      'pnpm dev:infra:check --office',
      'pnpm e2e:office:install',
      'pnpm e2e:office',
    ]);
    // Coupée avant la tâche, l'étape laisse le temps d'envoyer les traces.
    const e2e = office?.steps.find((step) => step.run === 'pnpm e2e:office');
    expect(e2e?.['timeout-minutes']).toBe(25);
    // Les autres parcours ne téléchargent pas Collabora, et ne lancent pas ceux de l'éditeur.
    const others = runsOf(all['e2e-part']);
    expect(others).not.toContain('pnpm dev:office');
    expect(others).not.toContain('pnpm e2e:office');
  });

  it('syncs CalDAV and CardDAV against the dev stack in the e2e parts', () => {
    const runs = runsOf(jobs()['e2e-part']);
    expect(runs).toContain('pnpm dav:sync');
    // Après la vérification de la pile, qui la sait prête.
    expect(runs.indexOf('pnpm dav:sync')).toBeGreaterThan(runs.indexOf('pnpm dev:infra:check'));
  });

  it('lets Dependabot watch every directory that holds a Dockerfile', () => {
    const { updates } = parse(readFileSync(join(ROOT, '.github', 'dependabot.yml'), 'utf8')) as {
      updates: { 'package-ecosystem': string; directories?: string[] }[];
    };
    const watched = updates.find((u) => u['package-ecosystem'] === 'docker')?.directories ?? [];
    const files = execFileSync('git', ['ls-files', '*Dockerfile'], { cwd: ROOT, encoding: 'utf8' });
    const holding = files
      .trim()
      .split('\n')
      .map((file) => `/${dirname(file)}`);
    expect([...watched].sort()).toEqual([...new Set(holding)].sort());
  });

  it('keeps Dependabot from proposing major versions that need manual work', () => {
    const { updates } = parse(readFileSync(join(ROOT, '.github', 'dependabot.yml'), 'utf8')) as {
      updates: {
        'package-ecosystem': string;
        ignore?: { 'dependency-name': string; 'update-types': string[] }[];
      }[];
    };
    const ignored = updates.find((u) => u['package-ecosystem'] === 'docker')?.ignore ?? [];
    expect(ignored).toEqual(
      ['node', 'dotnet/sdk', 'dotnet/runtime'].map((name) => ({
        'dependency-name': name,
        'update-types': ['version-update:semver-major'],
      })),
    );
  });

  it('publish checks the images it is about to sign', () => {
    const doc = parse(readFileSync(join(dir, 'ci.yml'), 'utf8')) as {
      jobs: Record<string, { steps: { run?: string }[] }>;
    };
    const runs = (doc.jobs.publish?.steps ?? []).map((step) => step.run).filter(Boolean);
    expect(runs.slice(-3)).toEqual([
      'pnpm images:build',
      'pnpm images:check',
      'pnpm images:publish',
    ]);
  });

  it('builds the Stalwart image when its pin changes, and publishes it only from main', () => {
    const doc = parse(readFileSync(join(dir, 'stalwart.yml'), 'utf8')) as {
      on: Record<string, { branches?: string[]; paths?: string[] }>;
      jobs: Record<
        string,
        {
          if?: string;
          permissions?: Record<string, string>;
          steps: { run?: string; env?: Record<string, string> }[];
        }
      >;
    };
    const watched = [
      'infra/stalwart/**',
      'infra/docker/stalwart.Dockerfile',
      // Tests de contrat de la version épinglée (D-67) et leur corpus.
      'packages/testing/src/stalwart*',
      'tools/compat/calendar/**',
    ];
    expect(doc.on.pull_request?.paths).toEqual(expect.arrayContaining(watched));
    expect(doc.on.push?.branches).toEqual(['main']);
    expect(doc.on.push?.paths).toEqual(expect.arrayContaining(watched));
    const runs = (job: string) =>
      (doc.jobs[job]?.steps ?? []).map((step) => step.run).filter(Boolean);
    expect(doc.jobs.build?.permissions).toEqual({ contents: 'read' });
    expect(runs('build').slice(-3)).toEqual([
      'pnpm images:build stalwart',
      'pnpm images:check stalwart',
      'pnpm test:stalwart',
    ]);
    expect(doc.jobs.publish?.if).toBe(
      "github.event_name == 'push' && github.ref == 'refs/heads/main'",
    );
    expect(doc.jobs.publish?.permissions).toEqual({
      contents: 'read',
      packages: 'write',
      'id-token': 'write',
    });
    expect(runs('publish').slice(-4)).toEqual([
      'pnpm images:build stalwart',
      'pnpm images:check stalwart',
      'pnpm test:stalwart',
      'pnpm images:publish stalwart',
    ]);
    // Les faits portent sur l'image qui vient d'être construite, pas sur l'image publiée par défaut.
    for (const job of ['build', 'publish']) {
      const step = doc.jobs[job]?.steps.find((s) => s.run === 'pnpm test:stalwart');
      expect(step?.env, job).toEqual({ NEWGATE_STALWART_IMAGE: 'newgate-stalwart:local' });
    }
  });

  it.each(files)('%s has no issues', (file) => {
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(
      checkWorkflow(readFileSync(join(dir, file), 'utf8'), file, Object.keys(scripts)),
    ).toEqual([]);
  });
});
