import { describe, expect, it } from 'vitest';
import { DuplicateCalendarError, StalwartUnavailableError } from '../domain/errors.ts';
import { createCalendarCollections } from './calendar-collections.ts';

const ACCOUNT = 'u@dav.example.org';
const HOME = '/dav/cal/u%40dav.example.org/';

const entry = (href: string, name: string, color?: string) =>
  `<D:response><D:href>${href}</D:href><D:propstat><D:prop><D:displayname>${name}</D:displayname>${
    color === undefined ? '' : `<E:calendar-color>${color}</E:calendar-color>`
  }</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
const multistatus = (...entries: string[]) =>
  `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:" xmlns:E="http://apple.com/ns/ical/">${entries.join('')}</D:multistatus>`;

function server(list: string, write: { status: number; body?: string } = { status: 207 }) {
  const requests: { method: string; url: string; body: string }[] = [];
  const fake = ((url: string, init: RequestInit) => {
    requests.push({ method: init.method ?? '', url, body: init.body as string });
    return Promise.resolve(
      init.method === 'PROPFIND'
        ? new Response(list, { status: 207 })
        : new Response(write.body ?? '', { status: write.status }),
    );
  }) as typeof fetch;
  return {
    requests,
    writes: () => requests.filter((r) => r.method !== 'PROPFIND'),
    api: createCalendarCollections({ baseUrl: 'http://stalwart:8080', fetch: fake }),
  };
}

const LIST = multistatus(
  entry(HOME, ACCOUNT),
  entry(`${HOME}default/`, 'Agenda'),
  entry(`${HOME}a%20b/`, 'R&amp;D &lt;1&gt;', '#1F5FBFFF'),
);

describe('calendar collections over CalDAV', () => {
  it('finds a calendar by its name and colour, and changes only what is asked', async () => {
    const { api, writes } = server(LIST);
    await api.update(
      't',
      ACCOUNT,
      { name: 'R&D <1>', color: '#1f5fbf' },
      { name: '</D:displayname>&' },
    );
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({
      method: 'PROPPATCH',
      url: `http://stalwart:8080${HOME}a%20b/`,
    });
    expect(writes()[0]?.body).toContain(
      '<D:displayname>&lt;/D:displayname&gt;&amp;</D:displayname>',
    );
    expect(writes()[0]?.body).not.toContain('calendar-color');
  });

  it('removes a colour', async () => {
    const { api, writes } = server(LIST);
    await api.update('t', ACCOUNT, { name: 'R&D <1>', color: '#1f5fbf' }, { color: null });
    expect(writes()[0]?.body).toContain(
      '<D:remove><D:prop><I:calendar-color/></D:prop></D:remove>',
    );
  });

  it('creates under a name of its own, inside the account', async () => {
    const { api, writes } = server(LIST, { status: 201 });
    await api.create('t', ACCOUNT, { name: 'Travail', color: '#2e7d32' });
    expect(writes()[0]?.method).toBe('MKCALENDAR');
    expect(writes()[0]?.url).toMatch(
      /^http:\/\/stalwart:8080\/dav\/cal\/u%40dav\.example\.org\/[0-9a-f-]{36}\/$/,
    );
  });

  it('refuses what would leave two calendars alike, and never guesses between two', async () => {
    const { api, writes } = server(LIST);
    await expect(api.create('t', ACCOUNT, { name: 'Agenda', color: null })).rejects.toThrow(
      DuplicateCalendarError,
    );
    await expect(
      api.update(
        't',
        ACCOUNT,
        { name: 'R&D <1>', color: '#1f5fbf' },
        { name: 'Agenda', color: null },
      ),
    ).rejects.toThrow(DuplicateCalendarError);
    const twins = server(multistatus(entry(`${HOME}a/`, 'Agenda'), entry(`${HOME}b/`, 'Agenda')));
    await expect(
      twins.api.update('t', ACCOUNT, { name: 'Agenda', color: null }, { name: 'x' }),
    ).rejects.toThrow(DuplicateCalendarError);
    expect([...writes(), ...twins.writes()]).toEqual([]);
  });

  it('never leaves the account, whatever address the server lists', async () => {
    const { api, writes } = server(multistatus(entry('/dav/cal/bob/..%2F..%2Fbob/', 'Piège')));
    await api.update('t', ACCOUNT, { name: 'Piège', color: null }, { name: 'x' });
    expect(writes()[0]?.url).toBe(`http://stalwart:8080${HOME}..%2F..%2Fbob/`);
  });

  it('skips an address or a name it cannot read, and still changes the others', async () => {
    const { api, writes } = server(
      multistatus(
        entry(`${HOME}%2e%2e/`, 'Dehors'),
        entry(`${HOME}%E9/`, 'Latin'),
        entry(`${HOME}a/`, '&#x110000;'),
        entry(`${HOME}b/`, 'Travail'),
      ),
    );
    for (const name of ['Dehors', 'Latin']) {
      await expect(api.update('t', ACCOUNT, { name, color: null }, { name: 'x' })).rejects.toThrow(
        StalwartUnavailableError,
      );
    }
    await api.update('t', ACCOUNT, { name: 'Travail', color: null }, { name: 'x' });
    expect(writes().map((w) => w.url)).toEqual([`http://stalwart:8080${HOME}b/`]);
  });

  it('writes one calendar at a time per account: two equal ones never pass together', async () => {
    const names: string[] = [];
    const fake = (async (_url: string, init: RequestInit) => {
      const list = multistatus(...names.map((n, i) => entry(`${HOME}${String(i)}/`, n)));
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (init.method === 'PROPFIND') return new Response(list, { status: 207 });
      names.push('Travail');
      return new Response('', { status: 201 });
    }) as typeof fetch;
    const api = createCalendarCollections({ baseUrl: 'http://stalwart:8080', fetch: fake });
    const create = () => api.create('t', ACCOUNT, { name: 'Travail', color: null });
    const results = await Promise.allSettled([create(), create()]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(names).toHaveLength(1);
  });

  it('reports a property refused inside a 207', async () => {
    const { api } = server(LIST, {
      status: 207,
      body: '<D:status>HTTP/1.1 403 Forbidden</D:status>',
    });
    await expect(
      api.update('t', ACCOUNT, { name: 'Agenda', color: null }, { name: 'x' }),
    ).rejects.toThrow(StalwartUnavailableError);
  });
});
