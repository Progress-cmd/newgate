import { startPostgres, type TestPostgres } from '@newgate/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scramVerifier } from './scram.ts';

let db: TestPostgres;
let admin: pg.Pool;

beforeAll(async () => {
  db = await startPostgres();
  admin = new pg.Pool({ connectionString: db.adminUrl });
});

afterAll(async () => {
  await admin.end();
  await db.stop();
});

async function canLogin(password: string): Promise<void> {
  const client = new pg.Client({ connectionString: db.urlFor('scram_t', password) });
  await client.connect();
  await client.end();
}

describe('scramVerifier against Postgres', () => {
  it('lets the role log in with the password and stores the verifier', async () => {
    const verifier = scramVerifier('dev-scram-password-1');
    await admin.query(`create role scram_t login password ${pg.escapeLiteral(verifier)}`);
    await expect(canLogin('dev-scram-password-1')).resolves.toBeUndefined();
    await expect(canLogin('wrong-password-123')).rejects.toThrow(/password authentication failed/);
    const { rows } = await admin.query<{ rolpassword: string }>(
      `select rolpassword from pg_authid where rolname = 'scram_t'`,
    );
    expect(rows).toEqual([{ rolpassword: verifier }]);
  });
});
