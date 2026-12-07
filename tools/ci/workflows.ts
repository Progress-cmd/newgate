// Règles des workflows GitHub Actions (D-17, D-40) : CI portable, actions épinglées,
// privilèges minimaux, aucun code non fiable exécuté avec des droits.
import { parse } from 'yaml';

export type WorkflowRule =
  | 'unpinned-action'
  | 'non-portable-run'
  | 'missing-permissions'
  | 'forbidden-trigger'
  | 'event-interpolation'
  | 'persisted-credentials'
  | 'unguarded-write'
  | 'unknown-script';

export interface WorkflowIssue {
  file: string;
  job: string;
  rule: WorkflowRule;
  detail: string;
}

interface Step {
  uses?: unknown;
  run?: unknown;
  with?: Record<string, unknown>;
}

interface Job {
  if?: unknown;
  permissions?: unknown;
  uses?: unknown;
  steps?: Step[];
}

/** Déclencheurs qui exécutent du code d'une PR avec les droits du dépôt. */
const FORBIDDEN_TRIGGERS = new Set(['pull_request_target', 'workflow_run']);

/** Seules commandes admises dans `run:` : la logique vit dans les scripts du dépôt (D-17). */
const PORTABLE_RUN: readonly RegExp[] = [
  /^pnpm (?!exec\b|dlx\b)[a-z][\w:-]*( .*)?$/,
  /^bash tools\/[\w/.-]+\.sh( .*)?$/,
];

/** Commandes de pnpm lui-même admises dans un workflow ; tout le reste doit être un script racine. */
const PNPM_BUILTINS = new Set(['install']);

/** Le script appelé par `pnpm <script>` ou `pnpm run <script>`, sinon undefined. */
function pnpmScript(line: string): string | undefined {
  const [, first, second] = /^pnpm ([\w:-]+)(?: ([\w:-]+))?/.exec(line) ?? [];
  if (first === undefined || PNPM_BUILTINS.has(first)) return undefined;
  return first === 'run' ? second : first;
}

const PINNED_ACTION = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/;
const PINNED_DOCKER = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;

/** Des droits en écriture (`write-all` ou une portée `write`). */
function writes(permissions: unknown): boolean {
  if (permissions === 'write-all') return true;
  if (permissions === null || typeof permissions !== 'object') return false;
  return Object.values(permissions).includes('write');
}

/** Seul un push sur main (code déjà relu et fusionné) reçoit des droits en écriture. */
function onlyPushToMain(condition: unknown): boolean {
  return (
    typeof condition === 'string' &&
    condition.includes("github.event_name == 'push'") &&
    condition.includes("github.ref == 'refs/heads/main'")
  );
}

function triggers(on: unknown): string[] {
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.filter((value): value is string => typeof value === 'string');
  if (on !== null && typeof on === 'object') return Object.keys(on);
  return [];
}

function pinned(uses: string): boolean {
  if (uses.startsWith('./')) return true;
  if (uses.startsWith('docker://')) return PINNED_DOCKER.test(uses);
  return PINNED_ACTION.test(uses);
}

function commandLines(run: string): string[] {
  return run
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

function checkStep(
  step: Step,
  issue: (rule: WorkflowRule, detail: string) => void,
  scripts: readonly string[] | undefined,
): void {
  if (typeof step.uses === 'string') {
    if (!pinned(step.uses)) issue('unpinned-action', step.uses);
    const persist = step.with?.['persist-credentials'];
    if (step.uses.startsWith('actions/checkout@') && persist !== false && persist !== 'false') {
      issue('persisted-credentials', step.uses);
    }
  }
  if (typeof step.run === 'string') {
    // Une expression ${{ }} dans run est substituée dans le script avant exécution : injection.
    // Les valeurs passent par env: et sont lues comme variables d'environnement.
    if (step.run.includes('${{')) issue('event-interpolation', step.run);
    for (const line of commandLines(step.run)) {
      if (!PORTABLE_RUN.some((rule) => rule.test(line))) {
        issue('non-portable-run', line);
        continue;
      }
      const script = pnpmScript(line);
      if (scripts !== undefined && script !== undefined && !scripts.includes(script)) {
        issue('unknown-script', line);
      }
    }
  }
}

/**
 * `scripts` : scripts du package.json racine ; si fourni, chaque `pnpm <script>` doit y figurer
 * (les étapes tournent à la racine du dépôt).
 */
export function checkWorkflow(
  source: string,
  file: string,
  scripts?: readonly string[],
): WorkflowIssue[] {
  const doc = parse(source) as { on?: unknown; permissions?: unknown; jobs?: Record<string, Job> };
  const issues: WorkflowIssue[] = [];
  const add = (job: string) => (rule: WorkflowRule, detail: string) => {
    issues.push({ file, job, rule, detail });
  };

  for (const trigger of triggers(doc.on)) {
    if (FORBIDDEN_TRIGGERS.has(trigger)) add('')('forbidden-trigger', trigger);
  }
  if (doc.permissions === undefined) {
    add('')('missing-permissions', 'permissions absent au niveau du workflow');
  }

  if (writes(doc.permissions))
    add('')('unguarded-write', 'droits en écriture pour tout le workflow');

  for (const [name, job] of Object.entries(doc.jobs ?? {})) {
    if (writes(job.permissions) && !onlyPushToMain(job.if)) {
      add(name)('unguarded-write', 'droits en écriture hors push sur main');
    }
    if (typeof job.uses === 'string' && !pinned(job.uses)) add(name)('unpinned-action', job.uses);
    for (const step of job.steps ?? []) checkStep(step, add(name), scripts);
  }
  return issues;
}
