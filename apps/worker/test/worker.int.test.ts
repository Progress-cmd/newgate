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
  type ClaimFilter,
  createLogger,
  createOutboxRelay,
  type EventHandlers,
  newId,
  type OutboxEvent,
  type OutboxRelay,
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
import { createWorker, MAX_ATTEMPTS, type Lane } from '../src/worker.ts';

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
    const worker = createWorker({ sources: sources(), handlers, logger: silent_ });
    expect(await worker.runOnce()).toEqual({ delivered: 1, failed: 1 });
    // L'échec repousse l'événement (reprise espacée, D-91) : rien à livrer avant son heure.
    expect(await worker.runOnce()).toEqual({ delivered: 0, failed: 0 });
    await mdb.env.superuser.query('update tenancy.outbox set available_at = now()');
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

async function outboxRow(table: string): Promise<{
  attempts: number;
  failed_at: Date | null;
  last_error: string | null;
  claimed_until: Date | null;
  secs_until_available: number;
}> {
  const { rows } = await mdb.env.superuser.query(
    `select attempts, failed_at, last_error, claimed_until,
            extract(epoch from (available_at - now()))::float8 as secs_until_available
       from ${table}`,
  );
  expect(rows).toHaveLength(1);
  return rows[0] as never;
}

describe('createWorker : reprise espacée et file des échecs (D-91)', () => {
  it('a failure pushes the event back by retryDelaySeconds(attempts)', async () => {
    await newTenant('espace');
    const worker = createWorker({
      sources: [{ module: 'tenancy', relay: mdb.openRelay('tenancy') }],
      handlers: { 'tenancy.tenant.created': [() => Promise.reject(new Error('panne'))] },
      logger: silent_,
    });
    // Tentatives 1, 2, 3 : 1, 2, 4 minutes ; la mise à l'heure rend l'événement réclamable.
    for (const minutes of [1, 2, 4]) {
      expect(await worker.runOnce()).toEqual({ delivered: 0, failed: 1 });
      const row = await outboxRow('tenancy.outbox');
      expect(row.claimed_until).toBeNull();
      expect(row.secs_until_available).toBeGreaterThan(minutes * 60 - 30);
      expect(row.secs_until_available).toBeLessThanOrEqual(minutes * 60);
      await mdb.env.superuser.query('update tenancy.outbox set available_at = now()');
    }
    await mdb.env.superuser.query('truncate tenancy.outbox');
  });

  it('the 10th failed attempt goes to the failed queue, logged without payload or message', async () => {
    const T = await newTenant('dixieme');
    await mdb.env.superuser.query('update tenancy.outbox set attempts = $1', [MAX_ATTEMPTS - 1]);
    const relay = mdb.openRelay('tenancy');
    const worker = createWorker({
      sources: [{ module: 'tenancy', relay }],
      handlers: {
        'tenancy.tenant.created': [() => Promise.reject(new TypeError('secret-message'))],
      },
      logger: capturingLogger(),
    });
    expect(await worker.runOnce()).toEqual({ delivered: 0, failed: 1 });
    const row = await outboxRow('tenancy.outbox');
    expect(row.attempts).toBe(MAX_ATTEMPTS);
    expect(row.failed_at).toBeInstanceOf(Date);
    expect(row.last_error).toBe('TypeError');
    expect(await relay.countFailed()).toBe(1);
    const all = logs.join('');
    expect(all).toContain('"level":50');
    expect(all).toContain('TypeError');
    expect(all).not.toContain('secret-message');
    expect(all).not.toContain(T);
    // Plus jamais réclamé, même une fois l'heure passée.
    await mdb.env.superuser.query('update tenancy.outbox set available_at = now()');
    expect(await worker.runOnce()).toEqual({ delivered: 0, failed: 0 });
    await relay.discardFailed((await relay.listFailed(10)).map((f) => f.id));
  });

  it('the 9th failed attempt stays in circulation', async () => {
    await newTenant('neuvieme');
    await mdb.env.superuser.query('update tenancy.outbox set attempts = $1', [MAX_ATTEMPTS - 2]);
    const relay = mdb.openRelay('tenancy');
    const worker = createWorker({
      sources: [{ module: 'tenancy', relay }],
      handlers: { 'tenancy.tenant.created': [() => Promise.reject(new TypeError('x'))] },
      logger: silent_,
    });
    expect(await worker.runOnce()).toEqual({ delivered: 0, failed: 1 });
    expect(await relay.countFailed()).toBe(0);
    expect((await outboxRow('tenancy.outbox')).failed_at).toBeNull();
    await mdb.env.superuser.query('truncate tenancy.outbox');
  });
});

function spyRelay(relay: OutboxRelay, seen: (ClaimFilter | undefined)[]): OutboxRelay {
  return new Proxy(relay, {
    get(target, property: string | symbol) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      const method = value.bind(target) as (...args: unknown[]) => unknown;
      if (property !== 'claim') return method;
      return (limit: number, lease: number, filter?: ClaimFilter) => {
        seen.push(filter);
        return method(limit, lease, filter);
      };
    },
  });
}

describe('createWorker : voies', () => {
  const scanLane: Lane = {
    name: 'scan',
    filter: { types: ['identity.user.created'], priorityTypes: ['identity.user.created'] },
    batchSize: 1,
    leaseSeconds: 900,
  };

  it('the default lane excludes the types of the other lanes, each lane claims with its own parameters', async () => {
    const seen: (ClaimFilter | undefined)[] = [];
    const worker = createWorker({
      sources: [{ module: 'identity', relay: spyRelay(mdb.openRelay('identity'), seen) }],
      handlers: {},
      logger: silent_,
      lanes: [scanLane],
    });
    await worker.runOnce();
    expect(seen).toHaveLength(2);
    expect(seen).toContainEqual(scanLane.filter);
    expect(seen).toContainEqual({ excludeTypes: ['identity.user.created'] });
  });

  it('reserved types are claimed by no lane: their events wait in the outbox (scan not configured)', async () => {
    const A = await newTenant('reserve');
    await identity.createUser(A, { keycloakSub: newId(), email: 'r@r.test', displayName: 'r' });
    const seen: (ClaimFilter | undefined)[] = [];
    const handled: string[] = [];
    const worker = createWorker({
      sources: [{ module: 'identity', relay: spyRelay(mdb.openRelay('identity'), seen) }],
      handlers: {
        'identity.user.created': [
          (e) => {
            handled.push(e.type);
            return Promise.resolve();
          },
        ],
      },
      logger: silent_,
      reservedTypes: ['identity.user.created'],
    });
    expect(await worker.runOnce()).toEqual({ delivered: 0, failed: 0 });
    expect(seen).toEqual([{ excludeTypes: ['identity.user.created'] }]);
    expect(handled).toEqual([]);
    const left = await mdb.env.superuser.query(
      `select count(*)::int as n from identity.outbox where type = 'identity.user.created'`,
    );
    expect((left.rows[0] as { n: number }).n).toBeGreaterThan(0);
  });

  it('delivers each event on the lane of its type, once', async () => {
    const A = await newTenant('voies');
    await identity.createUser(A, { keycloakSub: newId(), email: 'v@v.test', displayName: 'v' });
    const seen: string[] = [];
    const record = (e: OutboxEvent) => {
      seen.push(e.type);
      return Promise.resolve();
    };
    const worker = createWorker({
      sources: sources(),
      handlers: { 'tenancy.tenant.created': [record], 'identity.user.created': [record] },
      logger: silent_,
      lanes: [scanLane],
    });
    expect(await worker.runOnce()).toEqual({ delivered: 2, failed: 0 });
    expect(seen.sort()).toEqual(['identity.user.created', 'tenancy.tenant.created']);
  });

  it('a slow lane does not delay the other', async () => {
    const A = await newTenant('lente');
    await identity.createUser(A, { keycloakSub: newId(), email: 'l@l.test', displayName: 'l' });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let slowStarted = false;
    let defaultDeliveredAt = 0;
    const handlers: EventHandlers = {
      // Voie d'analyse : un gestionnaire qui dure (5 s dans la réalité), retenu ici jusqu'à la fin du test.
      'identity.user.created': [
        async () => {
          slowStarted = true;
          await gate;
        },
      ],
      'tenancy.tenant.created': [
        () => {
          defaultDeliveredAt = Date.now();
          return Promise.resolve();
        },
      ],
    };
    // Source d'identité en premier : sans voies, son gestionnaire retenu bloquerait la source tenancy.
    const worker = createWorker({
      sources: sources().reverse(),
      handlers,
      logger: silent_,
      lanes: [scanLane],
    });
    const controller = new AbortController();
    // Le tenant de ce test est déjà publié ; la voie par défaut doit le livrer pendant que l'autre attend.
    const started = Date.now();
    const running = worker.run({ signal: controller.signal, pollMs: 20 });
    try {
      await vi.waitFor(() => {
        expect(slowStarted).toBe(true);
        expect(defaultDeliveredAt).toBeGreaterThan(0);
      });
      expect(defaultDeliveredAt - started).toBeLessThan(1000);
    } finally {
      release();
      controller.abort();
      await running;
    }
  });
});
