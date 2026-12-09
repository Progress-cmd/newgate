import {
  createIdentityModule,
  IDENTITY_MIGRATIONS_DIR,
  type IdentityApi,
} from '@newgate/module-identity';
import {
  createTenancyModule,
  TENANCY_MIGRATIONS_DIR,
  type TenancyApi,
} from '@newgate/module-tenancy';
import {
  createLogger,
  createOutboxRelay,
  type EventHandlers,
  newId,
  type OutboxEvent,
  parseTenantId,
  type TenantId,
} from '@newgate/platform';
import {
  relayPassword,
  startModuleTestDatabase,
  type ModuleTestDatabase,
} from '@newgate/platform/testing';
import { createServer, type AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorker } from '../src/worker.ts';

let mdb: ModuleTestDatabase;
let tenancy: TenancyApi;
let identity: IdentityApi;
let logs: string[];

const silent_ = createLogger({ name: 'worker-test', level: 'silent' });

function capturingLogger() {
  logs = [];
  return createLogger({
    name: 'worker-test',
    level: 'debug',
    destination: new Writable({
      write(chunk: Buffer, _enc, cb) {
        logs.push(chunk.toString());
        cb();
      },
    }),
  });
}

const sources = () => [
  { module: 'tenancy', relay: mdb.openRelay('tenancy') },
  { module: 'identity', relay: mdb.openRelay('identity') },
];

async function newTenant(name: string): Promise<TenantId> {
  return parseTenantId(
    (await tenancy.createTenant({ kind: 'organization', name, planId: 'pro' })).tenantId,
  );
}

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [
      { module: 'tenancy', migrationsDir: TENANCY_MIGRATIONS_DIR },
      { module: 'identity', migrationsDir: IDENTITY_MIGRATIONS_DIR },
    ],
  });
  tenancy = createTenancyModule({ db: mdb.open('tenancy') });
  identity = createIdentityModule({ db: mdb.open('identity'), tenancy });
});

afterAll(async () => {
  await mdb.close();
});

beforeEach(async () => {
  // Chaque test part d'outbox vides.
  const drain = createWorker({ sources: sources(), handlers: {}, logger: silent_ });
  while ((await drain.runOnce()).delivered > 0) {
    /* vide */
  }
});

describe('createWorker', () => {
  it('delivers events of every tenant to their handlers', async () => {
    const A = await newTenant('A');
    const B = await newTenant('B');
    await identity.createUser(A, { keycloakSub: newId(), email: 'a@a.test', displayName: 'a' });
    await identity.createUser(B, { keycloakSub: newId(), email: 'b@b.test', displayName: 'b' });
    const seen: string[] = [];
    const record = (e: OutboxEvent) => {
      seen.push(`${e.type}@${e.tenantId}`);
      return Promise.resolve();
    };
    const handlers: EventHandlers = {
      'tenancy.tenant.created': [record],
      'identity.user.created': [record],
    };
    const worker = createWorker({ sources: sources(), handlers, logger: silent_ });
    expect(await worker.runOnce()).toEqual({ delivered: 4, failed: 0 });
    expect(seen.sort()).toEqual(
      [
        `tenancy.tenant.created@${A}`,
        `tenancy.tenant.created@${B}`,
        `identity.user.created@${A}`,
        `identity.user.created@${B}`,
      ].sort(),
    );
    expect(await worker.runOnce()).toEqual({ delivered: 0, failed: 0 });
  });

  it('acknowledges events without handlers', async () => {
    await newTenant('lonely');
    const worker = createWorker({ sources: sources(), handlers: {}, logger: silent_ });
    expect(await worker.runOnce()).toEqual({ delivered: 1, failed: 0 });
    expect(await worker.runOnce()).toEqual({ delivered: 0, failed: 0 });
  });

  it('a failing handler leaves its event for retry', async () => {
    const X = await newTenant('X');
    await newTenant('Y');
    const attemptsSeenForX: number[] = [];
    let failOnce = true;
    const handlers: EventHandlers = {
      'tenancy.tenant.created': [
        (e) => {
          if (e.tenantId !== X) return Promise.resolve();
          attemptsSeenForX.push(e.attempts);
          if (failOnce) {
            failOnce = false;
            return Promise.reject(new Error('panne passagère'));
          }
          return Promise.resolve();
        },
      ],
    };
    const worker = createWorker({ sources: sources(), handlers, logger: silent_, leaseSeconds: 1 });
    expect(await worker.runOnce()).toEqual({ delivered: 1, failed: 1 });
    expect(await worker.runOnce()).toEqual({ delivered: 0, failed: 0 });
    await new Promise((r) => setTimeout(r, 1100));
    expect(await worker.runOnce()).toEqual({ delivered: 1, failed: 0 });
    expect(attemptsSeenForX).toEqual([1, 2]);
  });

  it('one unreachable module does not stop the others', async () => {
    await newTenant('survivor');
    const broken = createOutboxRelay({
      module: 'identity',
      connectionString: mdb.env.db.urlFor('ngr_identity', relayPassword('identity')),
    });
    await broken.close();
    const worker = createWorker({
      sources: [
        { module: 'identity', relay: broken },
        { module: 'tenancy', relay: mdb.openRelay('tenancy') },
      ],
      handlers: {},
      logger: capturingLogger(),
    });
    expect(await worker.runOnce()).toEqual({ delivered: 1, failed: 0 });
    expect(logs.join('')).toContain('"module":"identity"');
  });

  it('a module that never answers does not block the others', async () => {
    await newTenant('patient');
    const silent = createServer(() => {
      /* accepte la connexion, ne répond jamais */
    });
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as AddressInfo;
    const stuck = createOutboxRelay({
      module: 'identity',
      connectionString: `postgres://ngr_identity:x@127.0.0.1:${String(port)}/newgate`,
      connectionTimeoutMillis: 300,
    });
    const worker = createWorker({
      sources: [
        { module: 'identity', relay: stuck },
        { module: 'tenancy', relay: mdb.openRelay('tenancy') },
      ],
      handlers: {},
      logger: silent_,
    });
    const started = Date.now();
    try {
      expect(await worker.runOnce()).toEqual({ delivered: 1, failed: 0 });
      expect(Date.now() - started).toBeLessThan(3000);
    } finally {
      await stuck.close();
      silent.close();
    }
  });

  it('logs failures without payload', async () => {
    const T = await newTenant('T');
    const user = await identity.createUser(T, {
      keycloakSub: newId(),
      email: 'p@t.test',
      displayName: 'p',
    });
    const worker = createWorker({
      sources: sources(),
      handlers: { 'identity.user.created': [() => Promise.reject(new TypeError('boom'))] },
      logger: capturingLogger(),
    });
    expect(await worker.runOnce()).toEqual({ delivered: 1, failed: 1 });
    const all = logs.join('');
    expect(all).toContain('identity.user.created');
    expect(all).toContain('TypeError');
    expect(all).not.toContain(user.userId);
    expect(all).not.toContain('boom');
  });

  it('run stops on abort', async () => {
    // Compter les lectures d'outbox : on n'annule qu'une fois le premier passage fini, pendant
    // l'attente (sur un runner lent, 100 ms ne suffisaient pas toujours à finir ce passage).
    let claims = 0;
    const watched = sources().map((source) => ({
      ...source,
      relay: new Proxy(source.relay, {
        get(target, property: string | symbol) {
          const value: unknown = Reflect.get(target, property, target);
          if (typeof value !== 'function') return value;
          const method = value.bind(target) as (...args: unknown[]) => unknown;
          if (property !== 'claim') return method;
          return async (...args: unknown[]) => {
            const result = await method(...args);
            claims += 1;
            return result;
          };
        },
      }),
    }));
    const worker = createWorker({ sources: watched, handlers: {}, logger: silent_ });
    const controller = new AbortController();
    const running = worker.run({ signal: controller.signal, pollMs: 5000 });
    // Premier passage sur toutes les sources : sur un runner chargé, plus d'une seconde (défaut de
    // waitFor) ; la mesure qui compte est celle d'après l'annulation.
    await vi.waitFor(
      () => {
        expect(claims).toBe(watched.length);
      },
      { timeout: 15_000 },
    );
    await new Promise((r) => setTimeout(r, 20));
    const abortedAt = Date.now();
    controller.abort();
    await running;
    expect(Date.now() - abortedAt).toBeLessThan(200);
  });
});
