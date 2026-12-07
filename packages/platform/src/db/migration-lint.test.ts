import { describe, expect, it } from 'vitest';
import { lintMigration, type MigrationRule } from './migration-lint.ts';
import { tenantIsolationSql } from './rls.ts';

function rules(sql: string): MigrationRule[] {
  return lintMigration(sql).map((i) => i.rule);
}

describe('lintMigration', () => {
  it.each(['begin;', 'commit;', 'rollback;', 'savepoint s;', 'end;', 'COMMIT;'])(
    'flags transaction control: %s',
    (sql) => {
      expect(rules(sql)).toEqual(['transaction-control']);
    },
  );

  it.each([`set search_path = x;`, `select set_config('search_path', 'x', false);`])(
    'flags search_path changes: %s',
    (sql) => {
      expect(rules(sql)).toEqual(['search-path']);
    },
  );

  it('flags security definer functions', () => {
    expect(
      rules('create function f() returns int language sql security definer as $$ select 1 $$;'),
    ).toEqual(['security-definer']);
  });

  it('flags views without security_invoker', () => {
    expect(rules('create view v as select 1;')).toEqual(['view-without-security-invoker']);
  });

  it('accepts views with security_invoker', () => {
    expect(rules('create view v with (security_invoker = true) as select 1;')).toEqual([]);
  });

  it.each([
    'grant select on t to x;',
    'revoke select on t from x;',
    'alter default privileges grant select on tables to x;',
    'create role x;',
    'alter role x with superuser;',
    'alter table t owner to x;',
  ])('flags privilege changes: %s', (sql) => {
    expect(rules(sql)).toEqual(['privileges']);
  });

  it.each([
    'alter table t disable row level security;',
    'alter table t no force row level security;',
    'drop policy p on t;',
  ])('flags RLS weakening: %s', (sql) => {
    expect(rules(sql)).toEqual(['rls-weakening']);
  });

  it.each([
    '-- commit',
    '/* grant all on t to x; */ select 1;',
    `insert into t values ('grant all');`,
    `insert into t values ('it''s; commit');`,
    'create function g() returns void language plpgsql as $body$ begin perform 1; end $body$;',
  ])('ignores comments, strings and function bodies: %s', (sql) => {
    expect(rules(sql)).toEqual([]);
  });

  it('accepts a table with its tenant isolation policy', () => {
    expect(rules(`create table t (id int);\n${tenantIsolationSql('m.t')}`)).toEqual([]);
  });

  it('reports the line number', () => {
    expect(lintMigration('create table a(i int);\ncommit;')).toEqual([
      { rule: 'transaction-control', line: 2 },
    ]);
  });

  it('reports the line where the statement starts after a multi-line string', () => {
    expect(lintMigration(`insert into t values ('a\nb');\n\n  grant all on t to x;`)).toEqual([
      { rule: 'privileges', line: 4 },
    ]);
  });
});
