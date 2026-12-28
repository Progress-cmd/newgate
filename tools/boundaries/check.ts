import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { cruise, type ICruiseResult } from 'dependency-cruiser';
import { layers } from './layers.ts';
import { buildRuleSet } from './rules.ts';

const ROOTS = ['apps', 'modules', 'packages'];

export interface BoundaryViolation {
  rule: string;
  from: string;
  to: string;
}

export async function findViolations(baseDir: string): Promise<BoundaryViolation[]> {
  const roots = ROOTS.filter((root) => existsSync(join(baseDir, root)));
  if (roots.length === 0) return [];
  const { output } = await cruise(roots, {
    baseDir,
    validate: true,
    ruleSet: { forbidden: buildRuleSet(layers) },
    tsPreCompilationDeps: true,
    doNotFollow: { path: 'node_modules' },
    // node_modules n'est pas exclu : un import npm résolu doit rester visible des règles (domain-purity).
    exclude: { path: '(^|/)(dist|dist-viewer|fixtures)/|\\.test\\.tsx?$' },
  });
  const result = output as ICruiseResult;
  return result.summary.violations.map((v) => ({ rule: v.rule.name, from: v.from, to: v.to }));
}

/** Noms des règles violées, uniques et triés. */
export async function violatedRules(baseDir: string): Promise<string[]> {
  const violations = await findViolations(baseDir);
  return [...new Set(violations.map((v) => v.rule))].sort();
}
