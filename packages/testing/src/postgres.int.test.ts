import pg from 'pg';
import { expect, it } from 'vitest';
import { startPostgres } from './postgres.ts';

it('stops only once the clients are gone: a closing pool would get an error nobody listens to', async () => {
  // `pool.end()` rend la main avant que ses connexions soient coupées.
  const db = await startPostgres();
  const client = new pg.Client({ connectionString: db.adminUrl });
  const errors: string[] = [];
  client.on('error', (error) => errors.push(error.message));
  await client.connect();
  const stopped = db.stop();
  await new Promise((r) => setTimeout(r, 500));
  await client.end();
  await stopped;
  expect(errors).toEqual([]);
});

it('still stops when a client never leaves', async () => {
  const db = await startPostgres();
  const client = new pg.Client({ connectionString: db.adminUrl });
  const lost = new Promise((resolve) => client.on('error', resolve));
  await client.connect();
  await db.stop();
  await lost;
});
