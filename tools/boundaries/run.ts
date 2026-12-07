import { resolve } from 'node:path';
import { findViolations } from './check.ts';

const repoRoot = resolve(import.meta.dirname, '../..');
const violations = await findViolations(repoRoot);

if (violations.length > 0) {
  for (const v of violations) console.error(`✗ ${v.rule}: ${v.from} → ${v.to}`);
  console.error(`${String(violations.length)} violation(s) des frontières de modules.`);
  process.exit(1);
}
console.log('Frontières de modules : aucune violation.');
