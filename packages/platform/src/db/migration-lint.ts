/**
 * Contrôle statique des migrations, avant exécution.
 *
 * Garde-fou contre les erreurs, pas bac à sable : du SQL dynamique (EXECUTE dans un bloc DO ou une
 * fonction) échappe à l'analyse. Ce cas est couvert par le contrôle de l'état réel de la base après
 * chaque migration (invariants.ts), qui fait office de frontière.
 */

export type MigrationRule =
  | 'transaction-control'
  | 'search-path'
  | 'security-definer'
  | 'view-without-security-invoker'
  | 'privileges'
  | 'rls-weakening';

export interface MigrationIssue {
  rule: MigrationRule;
  line: number;
}

export class MigrationLintError extends Error {
  readonly issues: readonly { file: string; rule: MigrationRule; line: number }[];

  constructor(issues: readonly { file: string; rule: MigrationRule; line: number }[]) {
    super(
      `Migrations refusées : ${issues.map((i) => `${i.file}:${String(i.line)} ${i.rule}`).join(', ')}`,
    );
    this.name = 'MigrationLintError';
    this.issues = issues;
  }
}

const STATEMENT_RULES: readonly (readonly [MigrationRule, RegExp])[] = [
  [
    'transaction-control',
    /^(begin|commit|rollback|savepoint|release|end|abort|start transaction|prepare transaction)\b/,
  ],
  ['search-path', /^(set|reset) (session |local )?search_path\b/],
  ['security-definer', /\bsecurity definer\b/],
  ['view-without-security-invoker', /^alter view\b.*\bsecurity_invoker ?= ?(false|off|0|no)\b/],
  ['privileges', /^(grant|revoke)\b/],
  ['privileges', /^alter default privileges\b/],
  ['privileges', /^(create|alter|drop) (role|user|group)\b/],
  ['privileges', /^alter\b.*\bowner to\b/],
  ['privileges', /^reassign owned\b/],
  ['privileges', /^(set|reset) (session |local )?(role|session authorization)\b/],
  ['privileges', /^alter database\b/],
  ['rls-weakening', /^alter table\b.*\b(disable|no force) row level security\b/],
  ['rls-weakening', /^(drop|alter) policy\b/],
];

const CREATE_VIEW = /^create (or replace )?((temp|temporary) )?(recursive )?view\b/;
const SECURITY_INVOKER = /\bsecurity_invoker ?(= ?(true|on|1|yes)\b|[,)])/;
const SET_CONFIG = /\bset_config\s*\(\s*'/g;

/** Analyse une migration : une entrée par règle enfreinte et par instruction, avec sa ligne de départ. */
export function lintMigration(sql: string): MigrationIssue[] {
  const cleaned = blankCommentsAndLiterals(sql);
  const issues: MigrationIssue[] = [];
  let start = 0;
  while (start < cleaned.length) {
    const end = indexOrEnd(cleaned, ';', start);
    const raw = cleaned.slice(start, end);
    const offset = start + (raw.length - raw.trimStart().length);
    const statement = raw.trim().toLowerCase().replace(/\s+/g, ' ');
    if (statement !== '') {
      const line = lineAt(sql, offset);
      for (const rule of statementRules(statement, sql, cleaned, start, end)) {
        issues.push({ rule, line });
      }
    }
    start = end + 1;
  }
  return issues;
}

function statementRules(
  statement: string,
  sql: string,
  cleaned: string,
  start: number,
  end: number,
): Set<MigrationRule> {
  const found = new Set<MigrationRule>();
  for (const [rule, pattern] of STATEMENT_RULES) {
    if (pattern.test(statement)) found.add(rule);
  }
  if (CREATE_VIEW.test(statement) && !SECURITY_INVOKER.test(statement)) {
    found.add('view-without-security-invoker');
  }
  // Le nom du paramètre est dans une chaîne, effacée de `cleaned` : on le relit dans le texte d'origine.
  SET_CONFIG.lastIndex = start;
  for (
    let m = SET_CONFIG.exec(cleaned);
    m !== null && m.index < end;
    m = SET_CONFIG.exec(cleaned)
  ) {
    const open = m.index + m[0].length;
    const close = indexOrEnd(cleaned, "'", open);
    const name = sql.slice(open, close).replaceAll("''", "'").trim().toLowerCase();
    if (name === 'search_path') found.add('search-path');
  }
  return found;
}

/**
 * Remplace par des espaces les commentaires et le contenu des chaînes ('…', E'…', "…", $tag$…$tag$),
 * en gardant les délimiteurs de chaîne et les sauts de ligne : positions et numéros de ligne restent valables.
 */
function blankCommentsAndLiterals(sql: string): string {
  const out = sql.split('');
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to && k < sql.length; k++) if (sql[k] !== '\n') out[k] = ' ';
  };
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === '-' && next === '-') {
      const end = indexOrEnd(sql, '\n', i);
      blank(i, end);
      i = end;
    } else if (c === '/' && next === '*') {
      const end = endOfBlockComment(sql, i);
      blank(i, end);
      i = end;
    } else if (c === "'" || c === '"') {
      const escapes = c === "'" && /[eE]/.test(sql[i - 1] ?? '') && !isIdentChar(sql[i - 2]);
      const close = endOfQuoted(sql, i, c, escapes);
      blank(i + 1, close);
      i = close + 1;
    } else if (c === '$' && !isIdentChar(sql[i - 1])) {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tag === null) {
        i++;
        continue;
      }
      const bodyStart = i + tag[0].length;
      const close = indexOrEnd(sql, tag[0], bodyStart);
      blank(bodyStart, close);
      i = close + tag[0].length;
    } else {
      i++;
    }
  }
  return out.join('');
}

function endOfBlockComment(sql: string, from: number): number {
  let depth = 0;
  let i = from;
  while (i < sql.length) {
    if (sql.startsWith('/*', i)) {
      depth++;
      i += 2;
    } else if (sql.startsWith('*/', i)) {
      depth--;
      i += 2;
      if (depth === 0) return i;
    } else {
      i++;
    }
  }
  return sql.length;
}

/** Position du guillemet fermant (doublé = échappé ; antislash si chaîne E'…'). */
function endOfQuoted(sql: string, open: number, quote: string, escapes: boolean): number {
  let i = open + 1;
  while (i < sql.length) {
    const c = sql[i];
    if (escapes && c === '\\') {
      i += 2;
    } else if (c === quote) {
      if (sql[i + 1] === quote) i += 2;
      else return i;
    } else {
      i++;
    }
  }
  return sql.length;
}

function isIdentChar(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z0-9_$]/.test(c);
}

function indexOrEnd(text: string, search: string, from: number): number {
  const at = text.indexOf(search, from);
  return at === -1 ? text.length : at;
}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let k = 0; k < offset; k++) if (text[k] === '\n') line++;
  return line;
}
