// Synchronisation CalDAV et CardDAV scriptée (tâche 12 de la phase 2.1, US-2.1.10) : un client DAV
// (tsdav) contre la pile de dev, avec un mot de passe d'application, comme DAVx⁵ ou Thunderbird.
// Lancer par `pnpm dav:sync` (pile de dev démarrée : pnpm dev:infra) ; core est démarré ici.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCoreConfig, startCore } from '@newgate/core';
import { DAVClient, type DAVCalendar, type DAVCollection, type DAVResponse } from 'tsdav';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserLogin } from '../../devstack/browser-login.ts';
import { devAppEnv, publicUrl } from '../../devstack/dev-env.ts';
import { closeDevAgent, devFetch } from '../../devstack/http.ts';

const ALICE = { username: 'alice@acme.test', password: 'dev-alice-password' };
const BOB = { username: 'bob@globex.test', password: 'dev-bob-password' };

const APP = publicUrl('').replace(/\/$/, '');
const DAV = publicUrl('dav').replace(/\/$/, '');
/** Marque de cette exécution : la pile de dev garde les données d'une exécution à l'autre. */
const RUN = randomUUID().slice(0, 8);

let coreUrl = '';
/** Arrêt de core et révocation des mots de passe créés, même si un test échoue. */
const cleanups: (() => Promise<unknown>)[] = [];

interface User {
  // Réponse de l'API typée par l'appelant : ce test vérifie les champs qu'il lit.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
  api: <T>(method: string, path: string, body?: unknown) => Promise<{ status: number; body: T }>;
  username: string;
  password: { id: string; secret: string };
  /** Jeton Keycloak de la connexion (T7 : refusé par le DAV). */
  token: string;
}
let alice: User;
let bob: User;

async function signIn(user: { username: string; password: string }): Promise<User> {
  // Vraie connexion (auth_time) : la création d'un mot de passe exige une connexion récente.
  const token = await browserLogin(user);
  const api: User['api'] = async (method, path, body) => {
    const response = await fetch(`${coreUrl}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: (text === '' ? undefined : JSON.parse(text)) as never };
  };
  const settings = await api<{ server: string; username: string }>(
    'GET',
    '/app-passwords/dav-settings',
  );
  expect(settings.status).toBe(200);
  expect(settings.body.server).toBe(DAV);
  const created = await api<{ id: string; secret: string }>('POST', '/app-passwords', {
    label: `dav:sync ${RUN}`,
  });
  expect(created.status).toBe(201);
  cleanups.push(() => api('DELETE', `/app-passwords/${created.body.id}`));
  return { api, username: settings.body.username, password: created.body, token };
}

/** Client DAV d'un utilisateur, découvert depuis `serverUrl` (hôte seul, comme dans DAVx⁵). */
async function davClient(user: User, accountType: 'caldav' | 'carddav', serverUrl = DAV) {
  const client = new DAVClient({
    serverUrl,
    credentials: { username: user.username, password: user.password.secret },
    authMethod: 'Basic',
    defaultAccountType: accountType,
    fetch: devFetch,
  });
  await client.login();
  return client;
}

/** Requête DAV brute (statut seulement), avec des identifiants Basic donnés. */
async function davStatus(
  url: string,
  credentials: { username: string; password: string },
): Promise<number> {
  const response = await devFetch(url, {
    method: 'PROPFIND',
    headers: {
      authorization: `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}`,
      depth: '0',
      'content-type': 'application/xml; charset=utf-8',
    },
    body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/></d:prop></d:propfind>',
    redirect: 'manual',
  });
  await response.arrayBuffer();
  return response.status;
}

const replay = (file: string, uid: string) =>
  readFileSync(join(import.meta.dirname, 'davx5', file), 'utf8')
    .replaceAll('{{UID}}', uid)
    .replaceAll('{{RUN}}', RUN);

/** Valeur d'une propriété iCalendar ou vCard (première occurrence, paramètres ignorés). */
const property = (text: string, name: string) =>
  new RegExp(`^${name}(?:;[^:\\r\\n]*)?:(.*)$`, 'mi').exec(text.replace(/\r\n[ \t]/g, ''))?.[1];

/**
 * tsdav ne garde par défaut que les URL en `.ics` ; Stalwart nomme sans extension ce qui est créé par
 * JMAP (les RFC 4791 et 6352 laissent le nom libre, DAVx⁵ et Thunderbird ne regardent pas l'extension).
 */
const anyUrl = () => true;

const syncTokenOf = (responses: DAVResponse[]) =>
  (responses[0]?.raw as { multistatus?: { syncToken?: string } } | undefined)?.multistatus
    ?.syncToken;

const defaultCalendar = (calendars: DAVCalendar[]) => {
  const calendar = calendars.find((c) => c.components?.includes('VEVENT') ?? true);
  if (calendar === undefined) throw new Error('aucun agenda en DAV');
  return calendar;
};
const firstBook = (books: DAVCollection[]) => {
  const book = books[0];
  if (book === undefined) throw new Error('aucun carnet en DAV');
  return book;
};

beforeAll(async () => {
  const config = loadCoreConfig({
    ...devAppEnv(),
    NEWGATE_HTTP_PORT: '0',
    NEWGATE_LOG_LEVEL: 'silent',
  });
  const core = await startCore(config, { fetch: devFetch });
  coreUrl = core.url;
  cleanups.push(() => core.close());
  [alice, bob] = await Promise.all([signIn(ALICE), signIn(BOB)]);
});

afterAll(async () => {
  // Révocations d'abord, core ensuite (ajouté en premier).
  for (const cleanup of cleanups.reverse()) await cleanup();
  await closeDevAgent();
});

describe('discovery', () => {
  it('finds the calendar home from the DAV host alone', async () => {
    const client = await davClient(alice, 'caldav');
    expect(client.account?.rootUrl?.startsWith(DAV)).toBe(true);
    expect(client.account?.principalUrl).toMatch(new RegExp(`^${DAV}/dav/pal/`));
    expect(client.account?.homeUrl).toMatch(new RegExp(`^${DAV}/dav/cal/`));
    expect((await client.fetchCalendars()).length).toBeGreaterThan(0);
  });

  it('finds the address book home from the DAV host alone', async () => {
    const client = await davClient(alice, 'carddav');
    expect(client.account?.homeUrl).toMatch(new RegExp(`^${DAV}/dav/card/`));
    expect((await client.fetchAddressBooks()).length).toBeGreaterThan(0);
  });

  it('follows the well-known redirect of the app host to the DAV host', async () => {
    const client = await davClient(alice, 'caldav', APP);
    expect(client.account?.homeUrl).toMatch(new RegExp(`^${DAV}/dav/cal/`));
  });
});

describe('calendar', () => {
  it('reports a change through sync-collection, with a new token', async () => {
    const client = await davClient(alice, 'caldav');
    const calendar = defaultCalendar(await client.fetchCalendars());
    const first = await client.syncCollection({
      url: calendar.url,
      props: { 'd:getetag': {} },
      syncLevel: 1,
      syncToken: '',
    });
    const token = syncTokenOf(first);
    expect(token).toBeTruthy();

    const created = await alice.api<{ id: string; uid: string }>('POST', '/calendar/events', {
      title: `Synchronisé ${RUN}`,
      start: '2027-01-11T10:00:00',
      end: '2027-01-11T11:00:00',
      allDay: false,
      timeZone: 'Europe/Paris',
    });
    expect(created.status).toBe(201);

    const next = await client.syncCollection({
      url: calendar.url,
      props: { 'd:getetag': {} },
      syncLevel: 1,
      syncToken: token ?? '',
    });
    const changed = next.filter((r) => r.href !== undefined && r.status !== 404);
    expect(changed.length).toBeGreaterThan(0);
    const newToken = syncTokenOf(next);
    expect(newToken).toBeTruthy();
    expect(newToken).not.toBe(token);

    // L'événement créé par l'API est lu en CalDAV, fuseau compris.
    const objects = await client.fetchCalendarObjects({ calendar, urlFilter: anyUrl });
    const ics = objects.map((o) => String(o.data)).find((d) => d.includes(created.body.uid));
    expect(ics).toBeDefined();
    expect(property(ics ?? '', 'SUMMARY')).toBe(`Synchronisé ${RUN}`);
    expect(ics).toMatch(/DTSTART;TZID=Europe\/Paris:20270111T100000/);
    await alice.api('DELETE', `/calendar/events/${created.body.id}`);
  });

  it('shows in the web an event written over CalDAV', async () => {
    const client = await davClient(alice, 'caldav');
    const calendar = defaultCalendar(await client.fetchCalendars());
    const uid = `${randomUUID()}@dav-sync.test`;
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//NewGate//dav-sync//FR',
      'BEGIN:VEVENT',
      `UID:${uid}`,
      'DTSTAMP:20261201T101500Z',
      'DTSTART:20270113T080000Z',
      'DTEND:20270113T090000Z',
      `SUMMARY:Écrit en DAV ${RUN}`,
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    const put = await client.createCalendarObject({
      calendar,
      filename: `${RUN}-a.ics`,
      iCalString: ics,
    });
    expect(put.status).toBe(201);
    const window = new URLSearchParams({
      from: '2027-01-13T00:00:00',
      to: '2027-01-14T00:00:00',
      timeZone: 'Europe/Paris',
    });
    const seen = await alice.api<{ items: { title: string; start: string; eventId: string }[] }>(
      'GET',
      `/calendar/occurrences?${window.toString()}`,
    );
    const occurrence = seen.body.items.find((o) => o.title === `Écrit en DAV ${RUN}`);
    expect(occurrence?.start).toBe('2027-01-13T09:00:00');
    await alice.api('DELETE', `/calendar/events/${occurrence?.eventId ?? 'absent'}`);
  });

  it('keeps what DAVx⁵ wrote when the event is changed in the web', async () => {
    const client = await davClient(alice, 'caldav');
    const calendar = defaultCalendar(await client.fetchCalendars());
    const uid = randomUUID();
    const put = await client.createCalendarObject({
      calendar,
      filename: `${uid}.ics`,
      iCalString: replay('event.ics', uid),
    });
    expect(put.status).toBe(201);
    const window = new URLSearchParams({
      from: '2027-01-12T00:00:00',
      to: '2027-01-13T00:00:00',
      timeZone: 'Europe/Paris',
    });
    const seen = await alice.api<{ items: { title: string; eventId: string }[] }>(
      'GET',
      `/calendar/occurrences?${window.toString()}`,
    );
    const occurrence = seen.body.items.find((o) => o.title === `Réunion de chantier ${RUN}`);
    expect(occurrence).toBeDefined();
    const changed = await alice.api('PATCH', `/calendar/events/${occurrence?.eventId ?? ''}`, {
      title: `Réunion de chantier ${RUN} (déplacée)`,
    });
    expect(changed.status).toBe(200);

    const objects = await client.fetchCalendarObjects({ calendar, urlFilter: anyUrl });
    const ics = objects.map((o) => String(o.data)).find((d) => d.includes(uid)) ?? '';
    expect(property(ics, 'SUMMARY')).toBe(`Réunion de chantier ${RUN} (déplacée)`);
    expect(property(ics, 'LOCATION')).toBe('Atelier');
    expect(property(ics, 'DESCRIPTION')).toBe('Apporter les plans');
    expect(property(ics, 'CLASS')).toBe('PRIVATE');
    expect(property(ics, 'STATUS')).toBe('CONFIRMED');
    expect(property(ics, 'CATEGORIES')).toBe('Travail');
    expect(ics).toMatch(/BEGIN:VALARM[\s\S]*TRIGGER[^:]*:-PT15M[\s\S]*END:VALARM/);
    expect(ics).toMatch(/DTSTART;TZID=Europe\/Paris:20270112T090000/);
    await alice.api('DELETE', `/calendar/events/${occurrence?.eventId ?? ''}`);
  });
});

describe('contacts', () => {
  const vcard = (version: '3.0' | '4.0', uid: string, name: string) =>
    [
      'BEGIN:VCARD',
      `VERSION:${version}`,
      `UID:${uid}`,
      `FN:${name}`,
      `N:${name.split(' ').slice(1).join(' ')};${name.split(' ')[0] ?? ''};;;`,
      'EMAIL;TYPE=work:sync@example.org',
      // vCard 4.0 : numéro en URI tel: (RFC 6350 §6.4.1), comme l'écrivent iOS et DAVx⁵.
      version === '3.0'
        ? 'TEL;TYPE=cell:+33 6 11 22 33 44'
        : 'TEL;VALUE=uri;TYPE=cell:tel:+33-6-11-22-33-44',
      'END:VCARD',
      '',
    ].join('\r\n');

  for (const version of ['3.0', '4.0'] as const) {
    it(`goes from CardDAV to the web and back in vCard ${version}`, async () => {
      const client = await davClient(alice, 'carddav');
      const book = firstBook(await client.fetchAddressBooks());
      const uid = randomUUID();
      const name = `Vcard${version.replace('.', '')} Sync${RUN}`;
      const put = await client.createVCard({
        addressBook: book,
        filename: `${uid}.vcf`,
        vCardString: vcard(version, uid, name),
      });
      expect(put.status).toBe(201);

      const found = await alice.api<{
        items: { id: string; name: { full: string }; emails: { value: string }[] }[];
      }>('GET', `/contacts?query=${encodeURIComponent(`Sync${RUN}`)}`);
      const contact = found.body.items.find((c) => c.name.full === name);
      expect(contact?.emails[0]?.value).toBe('sync@example.org');

      const changed = await alice.api('PATCH', `/contacts/${contact?.id ?? ''}`, {
        organization: 'Modifié dans le web',
      });
      expect(changed.status).toBe(200);
      const cards = await client.fetchVCards({ addressBook: book, urlFilter: anyUrl });
      const card = cards.map((c) => String(c.data)).find((d) => d.includes(uid)) ?? '';
      expect(property(card, 'ORG')).toMatch(/^Modifié dans le web/);
      expect(property(card, 'EMAIL')).toBe('sync@example.org');
      await alice.api('DELETE', `/contacts/${contact?.id ?? ''}`);
    });
  }

  it('reads over CardDAV a contact created in the web', async () => {
    const created = await alice.api<{ id: string }>('POST', '/contacts', {
      name: { given: 'Web', family: `Créé${RUN}`, full: `Web Créé${RUN}` },
      emails: [{ type: 'home', value: 'web@example.org' }],
      phones: [{ type: 'mobile', value: '+33 6 55 44 33 22' }],
    });
    expect(created.status).toBe(201);
    const client = await davClient(alice, 'carddav');
    const cards = await client.fetchVCards({
      addressBook: firstBook(await client.fetchAddressBooks()),
      urlFilter: anyUrl,
    });
    const card = cards.map((c) => String(c.data)).find((d) => d.includes(`Créé${RUN}`)) ?? '';
    expect(property(card, 'FN')).toBe(`Web Créé${RUN}`);
    expect(property(card, 'EMAIL')).toBe('web@example.org');
    await alice.api('DELETE', `/contacts/${created.body.id}`);
  });

  it('keeps what DAVx⁵ wrote when the contact is changed in the web', async () => {
    const client = await davClient(alice, 'carddav');
    const book = firstBook(await client.fetchAddressBooks());
    const uid = randomUUID();
    const put = await client.createVCard({
      addressBook: book,
      filename: `${uid}.vcf`,
      vCardString: replay('contact.vcf', uid),
    });
    expect(put.status).toBe(201);
    const found = await alice.api<{ items: { id: string; name: { full: string } }[] }>(
      'GET',
      `/contacts?query=${encodeURIComponent(`Morel ${RUN}`)}`,
    );
    const contact = found.body.items.find((c) => c.name.full === `Ange Morel ${RUN}`);
    expect(contact).toBeDefined();
    const changed = await alice.api('PATCH', `/contacts/${contact?.id ?? ''}`, {
      phones: [
        { type: 'mobile', value: '+33 6 98 76 54 32' },
        { type: 'work', value: '+33 4 72 00 00 00' },
      ],
      note: 'Rappeler en janvier',
    });
    expect(changed.status).toBe(200);

    const cards = await client.fetchVCards({ addressBook: book, urlFilter: anyUrl });
    const card = cards.map((c) => String(c.data)).find((d) => d.includes(uid)) ?? '';
    expect(card).toMatch(/\+33 4 72 00 00 00/);
    expect(property(card, 'NOTE')).toBe('Rappeler en janvier');
    // Ce que l'interface ne connaît pas reste intact.
    expect(property(card, 'NICKNAME')).toBe('Gégé');
    expect(property(card, 'TITLE')).toBe('Ébéniste');
    expect(property(card, 'BDAY')).toMatch(/^1984-?03-?07/);
    expect(property(card, 'CATEGORIES')).toBe('Clients,Lyon');
    expect(property(card, 'X-PHONETIC-FIRST-NAME')).toBe('Anj');
    expect(property(card, 'IMPP')).toBe('xmpp:ange@example.org');
    expect(property(card, 'URL')).toBe('https://example.org/ange');
    expect(property(card, 'ADR')).toMatch(/12 rue des Lilas;Lyon;;69003;France/);
    await alice.api('DELETE', `/contacts/${contact?.id ?? ''}`);
  });
});

describe('access', () => {
  it("refuses Bob's password on Alice's collections", async () => {
    const client = await davClient(alice, 'caldav');
    const calendar = defaultCalendar(await client.fetchCalendars());
    const status = await davStatus(calendar.url, {
      username: bob.username,
      password: bob.password.secret,
    });
    expect([403, 404]).toContain(status);
    const books = await (await davClient(alice, 'carddav')).fetchAddressBooks();
    const bookStatus = await davStatus(firstBook(books).url, {
      username: bob.username,
      password: bob.password.secret,
    });
    expect([403, 404]).toContain(bookStatus);
  });

  it('refuses Keycloak passwords and tokens, and the secret of another user (T7)', async () => {
    for (const credentials of [
      // Mot de passe Keycloak, avec le nom du compte Stalwart puis avec l'identifiant Keycloak.
      { username: alice.username, password: ALICE.password },
      { username: ALICE.username, password: ALICE.password },
      // Secret de Bob avec le nom d'Alice.
      { username: alice.username, password: bob.password.secret },
    ]) {
      expect(await davStatus(`${DAV}/dav/cal/`, credentials)).toBe(401);
    }
    const bearer = await devFetch(`${DAV}/dav/cal/`, {
      method: 'PROPFIND',
      headers: { authorization: `Bearer ${alice.token}`, depth: '0' },
      redirect: 'manual',
    });
    await bearer.arrayBuffer();
    expect(bearer.status).toBe(401);
  });

  it('refuses a revoked password', async () => {
    const credentials = { username: alice.username, password: alice.password.secret };
    expect(await davStatus(`${DAV}/dav/cal/`, credentials)).not.toBe(401);
    const revoked = await alice.api('DELETE', `/app-passwords/${alice.password.id}`);
    expect(revoked.status).toBe(204);
    expect(await davStatus(`${DAV}/dav/cal/`, credentials)).toBe(401);
  });
});
