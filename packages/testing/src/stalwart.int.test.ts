import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStalwartTestServer, type StalwartTestServer } from './stalwart.ts';
import { createTestIssuer, type TestIssuer } from './stalwart-issuer.ts';

/*
 * Faits de la version épinglée de Stalwart (tâche 3 du plan 2.1, D-61, D-64, D-67).
 * Ces tests sont le contrat de la version : ils tournent dans `stalwart.yml` après chaque
 * construction de l'image, et une montée de version qui en casse un rouvre la décision liée.
 */

const SCOPE = {
  calendars: 'urn:ietf:params:oauth:scope:calendars',
  contacts: 'urn:ietf:params:oauth:scope:contacts',
  security: 'urn:stalwart:oauth:scope:security',
} as const;

const CORE = 'urn:ietf:params:jmap:core';
const CALENDARS = 'urn:ietf:params:jmap:calendars';
const CONTACTS = 'urn:ietf:params:jmap:contacts';
const PRINCIPALS = 'urn:ietf:params:jmap:principals';
const STALWART = 'urn:stalwart:jmap';

type MethodResponse = [string, Record<string, unknown>, string];

let issuer: TestIssuer;
let server: StalwartTestServer;

beforeAll(async () => {
  issuer = await createTestIssuer();
  server = await startStalwartTestServer({ issuer });
}, 300_000);

afterAll(async () => {
  await server.stop();
  await issuer.stop();
});

/** Un utilisateur NewGate : son nom de compte Stalwart est `<userId>@<domaine technique>` (E6). */
const newUser = () => {
  const userId = randomUUID();
  return { userId, account: `${userId}@${server.technicalDomain}` };
};

const tokenFor = (userId: string, scope: string, extra: Record<string, unknown> = {}) =>
  issuer.sign({
    sub: userId,
    aud: 'newgate-stalwart',
    scope,
    client_id: 'newgate-core',
    ...extra,
  });

const bearer = async (userId: string, scope: string) => `Bearer ${await tokenFor(userId, scope)}`;

async function session(authorization: string) {
  const response = await fetch(`${server.baseUrl}/jmap/session`, {
    headers: { authorization },
  });
  return {
    status: response.status,
    body: response.ok
      ? ((await response.json()) as {
          primaryAccounts: Record<string, string>;
          capabilities: Record<string, unknown>;
          username: string;
        })
      : null,
  };
}

async function jmap(authorization: string, using: string[], methodCalls: unknown[]) {
  const response = await fetch(server.jmapUrl, {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ using, methodCalls }),
  });
  const text = await response.text();
  if (!response.ok) return { status: response.status, responses: [] as MethodResponse[], text };
  const body = JSON.parse(text) as { methodResponses: MethodResponse[] };
  return { status: response.status, responses: body.methodResponses, text };
}

async function accountId(authorization: string, capability: string): Promise<string> {
  const { body } = await session(authorization);
  const id = body?.primaryAccounts[capability];
  if (!id) throw new Error(`no primary account for ${capability}`);
  return id;
}

async function dav(
  method: string,
  path: string,
  authorization: string,
  body?: string,
  headers: Record<string, string> = {},
) {
  const response = await fetch(new URL(path, server.baseUrl), {
    method,
    headers: { authorization, depth: '1', 'content-type': 'application/xml', ...headers },
    ...(body === undefined ? {} : { body }),
  });
  return { status: response.status, text: await response.text() };
}

const basic = (user: string, secret: string) =>
  `Basic ${Buffer.from(`${user}:${secret}`).toString('base64')}`;

const PROPFIND = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:resourcetype/></d:prop></d:propfind>`;

const davPath = (kind: 'cal' | 'card' | 'pal' | 'file', account: string) =>
  `/dav/${kind}/${encodeURIComponent(account)}/`;

describe('fait 1 : jetons dérivés signés par un émetteur en http (D-61)', () => {
  it('accepts an ES256 token from an http issuer and creates the account on first use', async () => {
    const { userId, account } = newUser();
    const { status, body } = await session(await bearer(userId, SCOPE.calendars));
    expect(status).toBe(200);
    expect(body?.username).toBe(account);
    expect(body?.primaryAccounts[CALENDARS]).toEqual(expect.any(String));
  });

  it('rejects a token without scope', async () => {
    const { userId } = newUser();
    const token = await issuer.sign({ sub: userId, aud: 'newgate-stalwart', client_id: 'x' });
    expect((await session(`Bearer ${token}`)).status).toBe(401);
  });

  it('rejects a token for another audience', async () => {
    const { userId } = newUser();
    const token = await tokenFor(userId, SCOPE.calendars, { aud: 'account' });
    expect((await session(`Bearer ${token}`)).status).toBe(401);
  });

  it('rejects an expired token', async () => {
    const { userId } = newUser();
    const past = Math.floor(Date.now() / 1000) - 600;
    const token = await tokenFor(userId, SCOPE.calendars, { iat: past - 60, exp: past });
    expect((await session(`Bearer ${token}`)).status).toBe(401);
  });

  it('limits a token to its scope: a calendars token cannot read contacts', async () => {
    const { userId } = newUser();
    const auth = await bearer(userId, SCOPE.calendars);
    const { body } = await session(auth);
    expect(body?.primaryAccounts[CONTACTS]).toBeUndefined();
  });
});

describe('fait 2 : agenda et carnet par défaut', () => {
  it('creates a default calendar and a default address book with the account', async () => {
    const { userId } = newUser();
    const cal = await bearer(userId, SCOPE.calendars);
    const calId = await accountId(cal, CALENDARS);
    const calendars = await jmap(
      cal,
      [CORE, CALENDARS],
      [['Calendar/get', { accountId: calId, ids: null }, 'c']],
    );
    expect(calendars.responses[0]?.[1]).toMatchObject({
      list: [expect.objectContaining({ name: 'Agenda', isDefault: true })],
    });

    const card = await bearer(userId, SCOPE.contacts);
    const cardId = await accountId(card, CONTACTS);
    const books = await jmap(
      card,
      [CORE, CONTACTS],
      [['AddressBook/get', { accountId: cardId, ids: null }, 'c']],
    );
    expect(books.responses[0]?.[1]).toMatchObject({
      list: [expect.objectContaining({ name: 'Contacts', isDefault: true })],
    });
  });
});

describe('fait 3 : isolation entre comptes', () => {
  it('refuses Principal/query', async () => {
    const alice = newUser();
    newUser();
    const auth = await bearer(alice.userId, SCOPE.calendars);
    const id = await accountId(auth, CALENDARS);
    const result = await jmap(
      auth,
      [CORE, CALENDARS, PRINCIPALS],
      [['Principal/query', { accountId: id }, 'q']],
    );
    const first = result.responses[0];
    expect(result.status === 200 ? [first?.[0], first?.[1].type] : result.status).not.toEqual([
      'Principal/query',
      undefined,
    ]);
  });

  it('refuses Alice the collections of Bob over CalDAV and CardDAV', async () => {
    const alice = newUser();
    const bob = newUser();
    // Bob existe vraiment : son compte est créé par un premier appel.
    await session(await bearer(bob.userId, SCOPE.calendars));
    const auth = await bearer(alice.userId, SCOPE.calendars);
    for (const kind of ['cal', 'card'] as const) {
      const { status } = await dav('PROPFIND', davPath(kind, bob.account), auth, PROPFIND);
      expect([401, 403, 404], `${kind}: ${String(status)}`).toContain(status);
    }
  });

  it('returns no property of Bob’s principal, only a 403 inside the multistatus', async () => {
    // Écart consigné : 207 pour un compte existant, 404 sinon. Le nom (UUID) n'est pas devinable.
    const alice = newUser();
    const bob = newUser();
    await session(await bearer(bob.userId, SCOPE.calendars));
    const auth = await bearer(alice.userId, SCOPE.calendars);
    const allprop = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:allprop/></d:propfind>';
    const { status, text } = await dav('PROPFIND', davPath('pal', bob.account), auth, allprop, {
      depth: '0',
    });
    expect([207, 403, 404]).toContain(status);
    expect(text).not.toMatch(/<(\w+:)?prop>/);
    if (status === 207) expect(text).toContain('403 Forbidden');
  });

  it('does not list other accounts under the DAV roots', async () => {
    const alice = newUser();
    const bob = newUser();
    await session(await bearer(bob.userId, SCOPE.calendars));
    const auth = await bearer(alice.userId, SCOPE.calendars);
    for (const root of ['/dav/cal/', '/dav/pal/']) {
      const { text } = await dav('PROPFIND', root, auth, PROPFIND);
      expect(text).not.toContain(bob.userId);
    }
  });

  it('answers no free/busy about Bob', async () => {
    const alice = newUser();
    const bob = newUser();
    await session(await bearer(bob.userId, SCOPE.calendars));
    const auth = await bearer(alice.userId, SCOPE.calendars);
    const id = await accountId(auth, CALENDARS);
    const result = await jmap(
      auth,
      [CORE, CALENDARS, PRINCIPALS],
      [
        [
          'Principal/getAvailability',
          {
            accountId: id,
            id: bob.account,
            utcStart: '2027-01-01T00:00:00Z',
            utcEnd: '2027-01-08T00:00:00Z',
          },
          'a',
        ],
      ],
    );
    expect(result.text).not.toMatch(/busyPeriods/);
  });
});

describe('fait 4 : mots de passe d’application restreints au DAV (D-62)', () => {
  const DAV_ONLY = Object.fromEntries(
    [
      'authenticate',
      'davSyncCollection',
      ...['Cal', 'Card'].flatMap((kind) =>
        ['PropFind', 'Get', 'Put', 'Delete', 'Query', 'MultiGet', 'PropPatch'].map(
          (verb) => `dav${kind}${verb}`,
        ),
      ),
    ].map((permission) => [permission, true]),
  );

  async function createAppPassword(userId: string) {
    // Stalwart n'accorde que les permissions que porte le jeton du donneur : la création exige
    // les portées security, calendars et contacts ensemble (écart à D-61, consigné).
    const auth = await bearer(userId, `${SCOPE.security} ${SCOPE.calendars} ${SCOPE.contacts}`);
    const id = await accountId(auth, STALWART);
    const result = await jmap(
      auth,
      [CORE, STALWART],
      [
        [
          'x:AppPassword/set',
          {
            accountId: id,
            create: {
              p: {
                description: 'Téléphone',
                permissions: { '@type': 'Replace', permissions: DAV_ONLY },
              },
            },
          },
          's',
        ],
      ],
    );
    const created = (
      result.responses[0]?.[1].created as Record<string, { id: string; secret: string }> | undefined
    )?.p;
    if (!created) throw new Error(`AppPassword/set failed: ${result.text}`);
    return { auth, accountId: id, ...created };
  }

  it('lets the secret reach CalDAV and CardDAV of its own account', async () => {
    const { userId, account } = newUser();
    const { secret } = await createAppPassword(userId);
    for (const kind of ['cal', 'card'] as const) {
      const { status } = await dav(
        'PROPFIND',
        davPath(kind, account),
        basic(account, secret),
        PROPFIND,
      );
      expect(status, kind).toBe(207);
    }
  });

  it('refuses the secret on JMAP and on file storage', async () => {
    const { userId, account } = newUser();
    const { secret } = await createAppPassword(userId);
    const auth = basic(account, secret);
    const result = await jmap(auth, [CORE, CALENDARS], [['Calendar/get', { ids: null }, 'c']]);
    expect(result.status === 200 ? result.text : result.status).not.toMatch(/"list"/);
    const files = await dav('PROPFIND', davPath('file', account), auth, PROPFIND);
    expect([401, 403, 404]).toContain(files.status);
  });

  it('stops working as soon as it is destroyed', async () => {
    const { userId, account } = newUser();
    const created = await createAppPassword(userId);
    await jmap(
      created.auth,
      [CORE, STALWART],
      [['x:AppPassword/set', { accountId: created.accountId, destroy: [created.id] }, 'd']],
    );
    const { status } = await dav(
      'PROPFIND',
      davPath('cal', account),
      basic(account, created.secret),
      PROPFIND,
    );
    expect(status).toBe(401);
  });

  it('cannot be used for Bob’s collections', async () => {
    const alice = newUser();
    const bob = newUser();
    await session(await bearer(bob.userId, SCOPE.calendars));
    const { secret } = await createAppPassword(alice.userId);
    const { status } = await dav(
      'PROPFIND',
      davPath('cal', bob.account),
      basic(alice.account, secret),
      PROPFIND,
    );
    expect([403, 404]).toContain(status);
  });
});

const CORPUS = new URL('../../../tools/compat/calendar/', import.meta.url);
const corpus = (name: string) => readFileSync(new URL(name, CORPUS), 'utf8');

/** Lignes d'un iCalendar dépliées (RFC 5545 §3.1). */
const unfold = (ics: string) => ics.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
const propertyNames = (ics: string) =>
  unfold(ics)
    .map((line) => line.split(/[;:]/, 1)[0] ?? '')
    .filter(Boolean);
/** Propriétés des événements seulement : Stalwart régénère les VTIMEZONE (X-LIC-LOCATION…). */
const eventPropertyNames = (ics: string) => {
  let depth = 0;
  return unfold(ics).flatMap((line) => {
    if (line === 'BEGIN:VEVENT') depth += 1;
    if (line === 'END:VEVENT') depth -= 1;
    return depth > 0 ? [line.split(/[;:]/, 1)[0] ?? ''] : [];
  });
};

describe('fait 5 : fidélité de CalendarEvent/parse puis /set (D-64)', () => {
  async function importThroughJmap(userId: string, ics: string) {
    const auth = await bearer(userId, SCOPE.calendars);
    const id = await accountId(auth, CALENDARS);
    const upload = await fetch(`${server.baseUrl}/jmap/upload/${id}/`, {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'text/calendar' },
      body: ics,
    });
    expect(upload.ok, await upload.clone().text()).toBe(true);
    const { blobId } = (await upload.json()) as { blobId: string };
    const calendars = await jmap(
      auth,
      [CORE, CALENDARS],
      [['Calendar/get', { accountId: id, ids: null }, 'c']],
    );
    const calendarId = (calendars.responses[0]?.[1].list as { id: string }[])[0]?.id ?? '';
    const parsed = await jmap(
      auth,
      [CORE, CALENDARS],
      [['CalendarEvent/parse', { accountId: id, blobIds: [blobId] }, 'p']],
    );
    const events = (
      parsed.responses[0]?.[1].parsed as Record<string, Record<string, unknown>[]> | undefined
    )?.[blobId];
    if (!events) throw new Error(`parse failed: ${parsed.text}`);
    const create = Object.fromEntries(
      // `method` (METHOD:PUBLISH de l'export) est immuable pour /set : l'import doit la retirer.
      events.map((event, index) => [
        `e${String(index)}`,
        {
          ...Object.fromEntries(Object.entries(event).filter(([key]) => key !== 'method')),
          calendarIds: { [calendarId]: true },
        },
      ]),
    );
    const set = await jmap(
      auth,
      [CORE, CALENDARS],
      [['CalendarEvent/set', { accountId: id, create, sendSchedulingMessages: false }, 's']],
    );
    return {
      auth,
      accountId: id,
      calendarId,
      events,
      set: set.responses[0]?.[1] ?? {},
      setText: set.text,
    };
  }

  async function readBackOverCalDav(auth: string, account: string) {
    const collection = `${davPath('cal', account)}default/`;
    const listing = await dav('PROPFIND', collection, auth, PROPFIND);
    // Les ressources n'ont pas d'extension `.ics` : tout href sous la collection en est une.
    const hrefs = [...listing.text.matchAll(/<(?:\w+:)?href>([^<]+)<\/(?:\w+:)?href>/g)]
      .map((m) => m[1] ?? '')
      .filter((href) => href !== collection && href.startsWith(collection));
    const bodies = await Promise.all(
      hrefs.map(async (href) => (await dav('GET', href, auth)).text),
    );
    return bodies.join('\n');
  }

  for (const file of ['google.ics', 'outlook.ics', 'thunderbird.ics']) {
    it(`keeps RRULE, EXDATE, RECURRENCE-ID, VALARM and X- properties of ${file}`, async () => {
      const { userId, account } = newUser();
      const source = corpus(file);
      const imported = await importThroughJmap(userId, source);
      expect(imported.set.notCreated ?? null, imported.setText).toBeNull();
      const back = await readBackOverCalDav(imported.auth, account);
      const kept = new Set(propertyNames(back));
      for (const name of ['RRULE', 'EXDATE', 'RECURRENCE-ID', 'VALARM']) {
        if (propertyNames(source).includes(name) || source.includes(`BEGIN:${name}`)) {
          expect(kept.has(name) || back.includes(`BEGIN:${name}`), `${file} ${name}\n${back}`).toBe(
            true,
          );
        }
      }
      const xSource = new Set(eventPropertyNames(source).filter((n) => n.startsWith('X-')));
      const lost = [...xSource].filter((name) => !kept.has(name));
      expect(lost, `${file}\n${back}`).toEqual([]);
    });
  }
});

describe('fait 6 : UID déjà présent', () => {
  it('reports what CalendarEvent/set does with a UID that already exists', async () => {
    const { userId } = newUser();
    const auth = await bearer(userId, SCOPE.calendars);
    const id = await accountId(auth, CALENDARS);
    const calendars = await jmap(
      auth,
      [CORE, CALENDARS],
      [['Calendar/get', { accountId: id, ids: null }, 'c']],
    );
    const calendarId = (calendars.responses[0]?.[1].list as { id: string }[])[0]?.id ?? '';
    const event = {
      '@type': 'Event',
      uid: 'same-uid@newgate.test',
      title: 'Premier',
      start: '2027-01-04T09:00:00',
      timeZone: 'Europe/Paris',
      duration: 'PT1H',
      calendarIds: { [calendarId]: true },
    };
    const create = (title: string) =>
      jmap(
        auth,
        [CORE, CALENDARS],
        [
          [
            'CalendarEvent/set',
            { accountId: id, create: { e: { ...event, title } }, sendSchedulingMessages: false },
            's',
          ],
        ],
      );
    expect((await create('Premier')).responses[0]?.[1].created).toBeTruthy();
    const second = await create('Second');
    // Comportement consigné dans docs/notes/stalwart-1.2.md : le doublon est refusé.
    expect(second.responses[0]?.[1].notCreated, second.text).toBeTruthy();
  });
});

describe('fait 8 : mémoire au repos', () => {
  it('records the resident memory of the idle server', () => {
    const usage = execFileSync(
      'docker',
      ['stats', '--no-stream', '--format', '{{.MemUsage}}', server.containerId],
      {
        encoding: 'utf8',
      },
    ).trim();
    console.info(`Stalwart idle memory: ${usage}`);
    expect(usage).toMatch(/iB/);
  });
});
