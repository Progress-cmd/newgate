import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { evaluateLicenses, type PackageLicense } from './evaluate.ts';
import { policy } from './policy.ts';

type PnpmLicenses = Record<string, { name: string; versions: string[]; license?: string }[]>;

const repoRoot = resolve(import.meta.dirname, '../..');
const raw = execFileSync('pnpm', ['licenses', 'list', '--json', '--recursive'], {
  cwd: repoRoot,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
const byLicense = JSON.parse(raw) as PnpmLicenses;

const pkgs: PackageLicense[] = Object.entries(byLicense).flatMap(([license, entries]) =>
  entries.flatMap((e) => e.versions.map((version) => ({ name: e.name, version, license }))),
);

const { violations } = evaluateLicenses(pkgs, policy);
if (violations.length > 0) {
  for (const v of violations) console.error(`✗ ${v.name}@${v.version}: ${v.license} (${v.reason})`);
  console.error(
    `${String(violations.length)} dépendance(s) avec une licence non autorisée (D-18).`,
  );
  process.exit(1);
}
console.log(`Licences : ${String(pkgs.length)} paquets vérifiés, aucune violation.`);
