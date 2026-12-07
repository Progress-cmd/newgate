// Contrôles des images, sur les sorties de `docker inspect` et `docker run` (fonctions pures).

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

function result(name: string, problems: string[]): CheckResult {
  return { name, ok: problems.length === 0, detail: problems.join(', ') };
}

/** L'utilisateur de l'image (`Config.User`) n'est ni vide ni root. */
export function checkNonRoot(user: string): CheckResult {
  const name = user.split(':')[0] ?? '';
  const root = name === '' || name === 'root' || name === '0';
  return result('utilisateur non-root', root ? [`utilisateur « ${user || '(vide)'} »`] : []);
}

/** Interdits partout : secrets, historique git, données de la pile de dev (CA locale). */
const FORBIDDEN_ANYWHERE: readonly RegExp[] = [
  /(^|\/)\.env(\..*)?$/,
  /(^|\/)\.git(\/|$)/,
  /\/infra\/services\/caddy\/data\//,
];

/** Outillage de dev : jamais parmi les dépendances installées. */
const FORBIDDEN_DEPENDENCIES: readonly RegExp[] = [
  /\/node_modules\/\.pnpm\/(vitest|typescript|tsx|eslint|prettier|@playwright\+test)@/,
];

/** Interdits dans notre code (hors node_modules : les paquets tiers livrent parfois leurs tests). */
const FORBIDDEN_OWN: readonly RegExp[] = [
  /\.test\.tsx?$/,
  /\/fixtures\//,
  /(^|\/)e2e\//,
  /\.(pem|key)$/,
];

function forbidden(path: string): boolean {
  if (FORBIDDEN_ANYWHERE.some((rule) => rule.test(path))) return true;
  if (FORBIDDEN_DEPENDENCIES.some((rule) => rule.test(path))) return true;
  return !path.includes('/node_modules/') && FORBIDDEN_OWN.some((rule) => rule.test(path));
}

/** Aucun chemin de la liste (sortie de `find`) n'est interdit. */
export function checkForbiddenPaths(paths: readonly string[]): CheckResult {
  return result('chemins interdits', paths.filter(forbidden).slice(0, 10));
}

/**
 * Lancée sans configuration, l'app charge tout son code puis s'arrête avec le code 1
 * et le journal « configuration invalide » : preuve que le démarrage par Node fonctionne.
 */
export function checkConfigErrorExit(run: { status: number | null; output: string }): CheckResult {
  const problems: string[] = [];
  if (run.status !== 1) problems.push(`code de sortie ${String(run.status)} au lieu de 1`);
  if (!run.output.includes('"msg":"configuration invalide"')) {
    problems.push(`journal « configuration invalide » absent : ${run.output.slice(0, 300)}`);
  }
  return result('démarrage sans configuration', problems);
}
