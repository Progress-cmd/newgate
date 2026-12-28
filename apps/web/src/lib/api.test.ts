import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type ApiClient, ApiError, createApiClient } from './api.ts';
import type { Auth, AuthUser } from './auth.ts';

const ME = {
  user: {
    id: '01a25215-ba26-7e56-9b98-a8af7abc7001',
    email: 'alice@acme.test',
    displayName: 'Alice Acme',
  },
  tenant: { id: '01a25215-ba26-7e56-9b98-a8af7abc7002', name: 'Acme', kind: 'organization' },
  entitlements: { storageGb: 100, maxMembers: 50, customDomain: true },
};

function user(token: string): AuthUser {
  return { accessToken: token, idToken: 'id', profile: { sub: 'kc-alice' } };
}

function fakeAuth(renewed: AuthUser | null = user('renewed')): Auth & { renewals: number } {
  let current: AuthUser | null = user('first');
  const auth = {
    renewals: 0,
    current: () => current,
    renew: () => {
      auth.renewals += 1;
      current = renewed;
      return Promise.resolve(renewed);
    },
    restore: () => Promise.resolve(current),
    discard: () => Promise.resolve(),
    login: () => Promise.resolve(),
    reauthenticate: () => Promise.resolve(),
    completeLogin: () => Promise.reject(new Error('unused')),
    logout: () => Promise.resolve(),
    subscribe: () => () => undefined,
  };
  return auth;
}

function json(status: number, body: unknown, type = 'application/json'): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });
}

function problem(status: number, slug: string): Response {
  return json(
    status,
    { type: `/problems/${slug}`, title: 'Titre', status, detail: 'détail interne', requestId: 'r' },
    'application/problem+json; charset=utf-8',
  );
}

describe('drive editor calls', () => {
  const NODE = '01a25215-ba26-7e56-9b98-a8af7abc7009';
  const call = async (response: Response, run: (api: ApiClient) => Promise<unknown>) => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(response));
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    const result = await run(api).catch((error: unknown) => error);
    const [url, init] = fetch.mock.calls[0] ?? [];
    return { result, url, method: init?.method, body: init?.body };
  };

  it('opens an edit session with a POST that carries nothing in its address', async () => {
    const session = {
      action: 'https://office.newgate.localhost/browser/abc/cool.html?WOPISrc=x',
      accessToken: 'jeton',
      accessTokenTtl: 1_797_000_000_000,
    };
    const { result, ...sent } = await call(json(200, session), (api) => api.openDriveEditor(NODE));
    expect(result).toEqual(session);
    expect(sent).toEqual({
      url: `/api/v1/drive/nodes/${NODE}/edit`,
      method: 'POST',
      body: undefined,
    });
  });

  it('reads until when an interrupted session still holds the file', async () => {
    const session = {
      action: 'https://office.newgate.localhost/browser/abc/cool.html?WOPISrc=x',
      accessToken: 'jeton',
      accessTokenTtl: 1_797_000_000_000,
      lockedUntil: '2026-12-13T14:42:00.000Z',
    };
    const { result } = await call(json(200, session), (api) => api.openDriveEditor(NODE));
    expect(result).toEqual(session);
    const bad = await call(json(200, { ...session, lockedUntil: 'bientôt' }), (api) =>
      api.openDriveEditor(NODE),
    );
    expect(bad.result).toMatchObject({ type: '/problems/invalid-response' });
  });

  it('refuses an editor address that is not https', async () => {
    const session = { action: 'javascript:alert(1)', accessToken: 'jeton', accessTokenTtl: 1 };
    const { result } = await call(json(200, session), (api) => api.openDriveEditor(NODE));
    expect(result).toMatchObject({ type: '/problems/invalid-response' });
  });

  it('creates a blank document', async () => {
    const { url, method, body } = await call(json(201, {}), (api) =>
      api.createDriveDocument(NODE, 'spreadsheet', 'budget'),
    );
    expect([url, method, body]).toEqual([
      `/api/v1/drive/nodes/${NODE}/documents`,
      'POST',
      JSON.stringify({ kind: 'spreadsheet', name: 'budget' }),
    ]);
  });

  const FORMAT = { bom: false, lineEnding: 'lf' as const };
  const TEXT = {
    name: 'notes.md',
    text: '# Notes',
    format: FORMAT,
    convertedFrom: null,
    mixedLineEndings: false,
    damaged: false,
    contentId: 'c1',
    canWrite: true,
    heldBy: null,
  };

  it('reads a text to edit it (D-129)', async () => {
    const { result, url, method } = await call(json(200, TEXT), (api) => api.readDriveText(NODE));
    expect([url, method]).toEqual([`/api/v1/drive/nodes/${NODE}/text`, 'GET']);
    expect(result).toEqual(TEXT);
    const bad = await call(json(200, { ...TEXT, format: { bom: false, lineEnding: 'x' } }), (api) =>
      api.readDriveText(NODE),
    );
    expect(bad.result).toMatchObject({ type: '/problems/invalid-response' });
  });

  it('begins, renews, saves and ends a text session', async () => {
    const session = { session: 's1', expiresAt: '2026-12-28T10:00:00.000Z', contentId: 'c1' };
    const path = `/api/v1/drive/nodes/${NODE}/text`;
    const seen = async (response: Response, run: (api: ApiClient) => Promise<unknown>) => {
      const { url, method, body } = await call(response, run);
      return [method, url, JSON.parse(body as string) as unknown];
    };
    expect(await seen(json(200, session), (api) => api.beginDriveText(NODE, true))).toEqual([
      'POST',
      `${path}/session`,
      { take: true },
    ]);
    expect(
      await seen(json(200, { contentId: 'c1' }), (api) => api.renewDriveText(NODE, 's1')),
    ).toEqual(['PUT', `${path}/session`, { session: 's1' }]);
    const input = { contentId: 'c1', text: 'a', format: FORMAT };
    expect(
      await seen(json(200, { contentId: 'c2', at: '2026-12-28T10:00:00.000Z' }), (api) =>
        api.saveDriveText(NODE, 's1', input),
      ),
    ).toEqual(['PUT', path, { session: 's1', ...input }]);
    expect(
      await seen(new Response(null, { status: 204 }), (api) => api.endDriveText(NODE, 's1')),
    ).toEqual(['POST', `${path}/session/end`, { session: 's1' }]);
  });

  it('gives up a text save that never ends', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(json(200, { contentId: 'c2' })),
    );
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    await api.saveDriveText(NODE, 's1', { contentId: 'c1', text: 'a', format: FORMAT });
    expect(fetch.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('ends a text session even while the page goes away', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(new Response(null, { status: 204 })),
    );
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    await api.endDriveText(NODE, 's1');
    expect(fetch.mock.calls[0]?.[1]?.keepalive).toBe(true);
  });
});

describe('drive browsing calls', () => {
  const NODE = '01a25215-ba26-7e56-9b98-a8af7abc7009';
  const sent = async (run: (api: ApiClient) => Promise<unknown>, response?: Response) => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(response ?? json(200, { items: [], next: null })),
    );
    await run(createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() }));
    const [url, init] = fetch.mock.calls[0] ?? [];
    return `${init?.method ?? ''} ${url as string}`;
  };

  it('lists a folder sorted and filtered, or as the server decides', async () => {
    expect(await sent((api) => api.listDriveChildren(NODE))).toBe(
      `GET /api/v1/drive/nodes/${NODE}/children`,
    );
    expect(
      await sent((api) =>
        api.listDriveChildren(NODE, 'c/1', { sort: 'size', order: 'desc', type: 'pdf' }),
      ),
    ).toBe(`GET /api/v1/drive/nodes/${NODE}/children?sort=size&order=desc&type=pdf&cursor=c%2F1`);
  });

  it('searches, and lists recents and favorites', async () => {
    expect(await sent((api) => api.searchDrive('été & co', { type: 'image' }))).toBe(
      'GET /api/v1/drive/search?q=%C3%A9t%C3%A9+%26+co&type=image',
    );
    expect(
      await sent((api) => api.searchDrive('', { type: 'folder', owner: 'me', within: NODE })),
    ).toBe(`GET /api/v1/drive/search?type=folder&owner=me&within=${NODE}`);
    expect(await sent((api) => api.listDriveRecent())).toBe('GET /api/v1/drive/recent');
    expect(await sent((api) => api.listDriveFavorites('c2'))).toBe(
      'GET /api/v1/drive/favorites?cursor=c2',
    );
  });

  it('searches the mail by several filters at once', async () => {
    expect(
      await sent((api) =>
        api.listMessages({
          filters: ['unread', 'attachment'],
          ...{ from: 'Chloé', to: 'asso.test', since: '2026-12-01T00:00:00.000Z' },
        }),
      ),
    ).toBe(
      'GET /api/v1/email/messages?from=Chlo%C3%A9&to=asso.test&since=2026-12-01T00%3A00%3A00.000Z&filter=unread&filter=attachment',
    );
  });

  it('shares, lists who has access, and takes it back', async () => {
    const empty = () => new Response(null, { status: 204 });
    const someone = { type: 'group', id: '0193a000-0000-7000-8000-000000000003' } as const;
    expect(await sent((api) => api.listDriveShared('c2'))).toBe(
      'GET /api/v1/drive/shared?cursor=c2',
    );
    expect(await sent((api) => api.listDriveShares(NODE))).toBe(
      `GET /api/v1/drive/nodes/${NODE}/shares`,
    );
    expect(await sent((api) => api.shareDriveNode(NODE, someone, 'editor'), empty())).toBe(
      `PUT /api/v1/drive/nodes/${NODE}/shares`,
    );
    expect(await sent((api) => api.unshareDriveNode(NODE, someone), empty())).toBe(
      `DELETE /api/v1/drive/nodes/${NODE}/shares/group/${someone.id}`,
    );
    expect(await sent((api) => api.searchMembers('é&'))).toBe('GET /api/v1/members?q=%C3%A9%26');
    expect(await sent((api) => api.searchMembers('a', 'user'))).toBe(
      'GET /api/v1/members?q=a&type=user',
    );
  });

  it('adds and removes a favorite', async () => {
    const empty = () => new Response(null, { status: 204 });
    expect(await sent((api) => api.setDriveFavorite(NODE, true), empty())).toBe(
      `PUT /api/v1/drive/nodes/${NODE}/favorite`,
    );
    expect(await sent((api) => api.setDriveFavorite(NODE, false), empty())).toBe(
      `DELETE /api/v1/drive/nodes/${NODE}/favorite`,
    );
  });
});

describe('api client', () => {
  it('runs zod without eval (strict CSP: no unsafe-eval)', () => {
    expect(z.config().jitless).toBe(true);
  });

  it('sends the bearer token to /api/v1/me', async () => {
    const fetch = vi.fn(() => Promise.resolve(json(200, ME)));
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    expect(await api.getMe()).toEqual(ME);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/me');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer first');
    expect(new Headers(init.headers).get('accept')).toBe('application/json');
  });

  it('retries once after a successful renew', async () => {
    const fetch = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(problem(401, 'unauthenticated'))
      .mockResolvedValueOnce(json(200, ME));
    const auth = fakeAuth();
    const onUnauthenticated = vi.fn();
    const api = createApiClient({ auth, fetch, onUnauthenticated });
    expect(await api.getMe()).toEqual(ME);
    expect(auth.renewals).toBe(1);
    const second = fetch.mock.calls[1] as unknown as [string, RequestInit];
    expect(new Headers(second[1].headers).get('authorization')).toBe('Bearer renewed');
    expect(onUnauthenticated).not.toHaveBeenCalled();
  });

  it('asks for an archive, and follows only an archive link of this server', async () => {
    const answer = (url: string | null) =>
      vi.fn<typeof globalThis.fetch>(() =>
        Promise.resolve(json(200, { url, expiresAt: null, skipped: [], skippedCount: 0 })),
      );
    const ask = (fetch: typeof globalThis.fetch) =>
      createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() }).issueDriveArchive([
        'n1',
        'n2',
      ]);
    const fetch = answer('/api/v1/drive/archives/t.abc');
    // L'archive note l'heure sans fuseau : celui de la personne part avec la demande.
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      timeZone: 'America/New_York',
    } as Intl.ResolvedDateTimeFormatOptions);
    expect((await ask(fetch)).url).toBe('/api/v1/drive/archives/t.abc?timeZone=America%2FNew_York');
    vi.restoreAllMocks();
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect([url, init?.method, init?.body]).toEqual([
      '/api/v1/drive/archives',
      'POST',
      JSON.stringify({ nodeIds: ['n1', 'n2'] }),
    ]);
    expect((await ask(answer(null))).url).toBeNull();
    for (const bad of ['https://evil.test/a', '//evil.test', '/api/v1/drive/archives/../me']) {
      await expect(ask(answer(bad))).rejects.toThrow();
    }
  });

  it('addresses the current content or one version of a file', async () => {
    const link = { url: '/api/v1/drive/downloads/t.abc', expiresAt: '2026-12-13T09:00:00Z' };
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(json(200, link)));
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    await api.issueDriveDownload('n1');
    await api.issueDriveDownload('n1', 'v1');
    expect(fetch.mock.calls.map(([url, init]) => [init?.method, url])).toEqual([
      ['POST', '/api/v1/drive/nodes/n1/download'],
      ['POST', '/api/v1/drive/nodes/n1/versions/v1/download'],
    ]);
  });

  it('releases the current content or one version, and reads the scan with its depositor flag', async () => {
    const node = {
      nodeId: '0193a000-0000-7000-8000-000000000002',
      kind: 'file',
      parentId: null,
      name: 'a.zip',
      sizeBytes: 1,
      createdAt: '',
      updatedAt: '',
      trashedAt: null,
      preview: null,
      type: null,
      favorite: false,
      locked: false,
      macros: false,
      access: 'owner',
      owner: null,
      shared: false,
      trashedBy: null,
      scan: {
        status: 'unscannable',
        reason: 'encrypted',
        signature: null,
        released: true,
        mine: true,
      },
    };
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(json(200, node)));
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    expect((await api.releaseDriveContent('n1')).scan).toMatchObject({
      released: true,
      mine: true,
    });
    await api.releaseDriveContent('n1', 'v1');
    const calls = fetch.mock.calls.map(([url, init]) => [init?.method, url, init?.body]);
    expect(calls).toEqual([
      ['POST', '/api/v1/drive/nodes/n1/release', undefined],
      ['POST', '/api/v1/drive/nodes/n1/release', JSON.stringify({ versionId: 'v1' })],
    ]);
  });

  it('gives up after a second 401 and calls onUnauthenticated once', async () => {
    const fetch = vi.fn(() => Promise.resolve(problem(401, 'unauthenticated')));
    const auth = fakeAuth();
    const onUnauthenticated = vi.fn();
    const api = createApiClient({ auth, fetch, onUnauthenticated });
    await expect(api.getMe()).rejects.toMatchObject({
      status: 401,
      type: '/problems/unauthenticated',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(auth.renewals).toBe(1);
    // Jeton renouvelé mais toujours refusé : le compte est refusé, la session n'a pas expiré.
    expect(onUnauthenticated).toHaveBeenCalledExactlyOnceWith('rejected');
  });

  it('gives up without retrying when the renew fails', async () => {
    const fetch = vi.fn(() => Promise.resolve(problem(401, 'unauthenticated')));
    const auth = fakeAuth(null);
    const onUnauthenticated = vi.fn();
    const api = createApiClient({ auth, fetch, onUnauthenticated });
    await expect(api.getMe()).rejects.toBeInstanceOf(ApiError);
    expect(fetch).toHaveBeenCalledOnce();
    expect(onUnauthenticated).toHaveBeenCalledExactlyOnceWith('expired');
  });

  it('retries with a token renewed meanwhile, without renewing again', async () => {
    const auth = fakeAuth();
    const fetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      const sent = new Headers(init?.headers).get('authorization');
      if (sent === 'Bearer first') {
        // Un autre appel a renouvelé le jeton pendant que celui-ci attendait sa réponse.
        void auth.renew();
        return Promise.resolve(problem(401, 'unauthenticated'));
      }
      return Promise.resolve(json(200, ME));
    });
    const api = createApiClient({ auth, fetch, onUnauthenticated: vi.fn() });
    expect(await api.getMe()).toEqual(ME);
    expect(auth.renewals).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('maps problem+json to ApiError without detail', async () => {
    const fetch = vi.fn(() => Promise.resolve(problem(403, 'tenant-not-provisioned')));
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    const error: unknown = await api.getMe().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 403, type: '/problems/tenant-not-provisioned' });
    expect(JSON.stringify(error)).not.toContain('détail interne');
    expect((error as Error).message).not.toContain('détail interne');
  });

  it('keeps the Retry-After delay of a refusal, in seconds (D-51)', async () => {
    const limited = problem(429, 'rate-limited');
    limited.headers.set('retry-after', '7');
    const fetch = vi.fn(() => Promise.resolve(limited));
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    const error: unknown = await api.getMe().catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 429, type: '/problems/rate-limited', retryAfter: 7 });
  });

  it('ignores a Retry-After that is not a small number of seconds', async () => {
    for (const value of ['Wed, 21 Oct 2026 07:28:00 GMT', '-1', '99999', '1.5', '']) {
      const limited = problem(429, 'rate-limited');
      limited.headers.set('retry-after', value);
      const fetch = vi.fn(() => Promise.resolve(limited));
      const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
      const error: unknown = await api.getMe().catch((e: unknown) => e);
      expect((error as ApiError).retryAfter).toBeUndefined();
    }
  });

  it('maps an unexpected problem type or body to a generic type', async () => {
    const fetch = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(
        json(500, { type: 'https://evil.example/x' }, 'application/problem+json'),
      )
      .mockResolvedValueOnce(new Response('<html>', { status: 502 }));
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    await expect(api.getMe()).rejects.toMatchObject({ status: 500, type: '/problems/unknown' });
    await expect(api.getMe()).rejects.toMatchObject({ status: 502, type: '/problems/unknown' });
  });

  it('maps a network failure to ApiError network', async () => {
    const fetch = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    await expect(api.getMe()).rejects.toMatchObject({ status: 0, type: '/problems/network' });
  });

  it('rejects a /me response that breaks the contract', async () => {
    const fetch = vi.fn(() =>
      Promise.resolve(json(200, { ...ME, tenant: { ...ME.tenant, kind: 'enterprise' } })),
    );
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    await expect(api.getMe()).rejects.toMatchObject({
      status: 200,
      type: '/problems/invalid-response',
    });
  });
});

describe('api client: calendar', () => {
  const calls = (fetch: ReturnType<typeof vi.fn>) =>
    fetch.mock.calls.map((c) => {
      const [url, init] = c as [string, RequestInit];
      return { url, method: init.method, headers: new Headers(init.headers), body: init.body };
    });

  it('asks the occurrences of a window in the time zone of the viewer', async () => {
    const fetch = vi.fn(() => Promise.resolve(json(200, { items: [], truncated: false })));
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    await api.listOccurrences({ from: '2026-12-07', to: '2026-12-14', timeZone: 'Europe/Paris' });
    expect(calls(fetch)[0]?.url).toBe(
      '/api/v1/calendar/occurrences?from=2026-12-07&to=2026-12-14&timeZone=Europe%2FParis',
    );
  });

  it('sends an .ics file as is, as text/calendar, to the chosen calendar', async () => {
    const fetch = vi.fn(() => Promise.resolve(json(200, { created: 1, skipped: 0, failed: [] })));
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    const file = new File(['BEGIN:VCALENDAR'], 'agenda.ics', { type: '' });
    expect(await api.importCalendar(file, 'cal-a')).toEqual({ created: 1, skipped: 0, failed: [] });
    const [call] = calls(fetch);
    expect(call?.url).toBe('/api/v1/calendar/imports?calendarId=cal-a');
    expect(call?.method).toBe('POST');
    expect(call?.headers.get('content-type')).toBe('text/calendar');
    expect(call?.headers.get('authorization')).toBe('Bearer first');
    expect(call?.body).toBe(file);
  });

  it('reads an exported calendar as text, and nothing else in its place', async () => {
    const ics = 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n';
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(ics, { headers: { 'content-type': 'text/calendar' } }))
      .mockResolvedValueOnce(new Response('<!doctype html>'));
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    expect(await api.exportCalendar('a/b')).toBe(ics);
    expect(calls(fetch)[0]?.url).toBe('/api/v1/calendar/calendars/a%2Fb/export');
    await expect(api.exportCalendar('a')).rejects.toMatchObject({
      type: '/problems/invalid-response',
    });
  });

  it('lists the calendars and drops a color that is not a plain hex color', async () => {
    const fetch = vi.fn(() =>
      Promise.resolve(
        json(200, {
          items: [
            { id: 'a', name: 'Agenda', color: '#3366FF', isDefault: true },
            { id: 'b', name: 'Autre', color: 'url(https://evil.test/x)', isDefault: false },
          ],
        }),
      ),
    );
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    expect(await api.listCalendars()).toEqual([
      { id: 'a', name: 'Agenda', color: '#3366FF', isDefault: true },
      { id: 'b', name: 'Autre', color: null, isDefault: false },
    ]);
  });
});

describe('api client: contacts and app passwords', () => {
  const calls = (fetch: ReturnType<typeof vi.fn>) =>
    fetch.mock.calls.map((c) => {
      const [url, init] = c as [string, RequestInit];
      return { url, method: init.method, headers: new Headers(init.headers), body: init.body };
    });

  it('does not renew the session on reauthentication-required: the page asks for a new sign-in', async () => {
    const fetch = vi.fn(() => Promise.resolve(problem(401, 'reauthentication-required')));
    const auth = fakeAuth();
    const onUnauthenticated = vi.fn();
    const api = createApiClient({ auth, fetch, onUnauthenticated });
    await expect(api.createAppPassword('Téléphone', 'dav')).rejects.toMatchObject({
      status: 401,
      type: '/problems/reauthentication-required',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(auth.renewals).toBe(0);
    expect(onUnauthenticated).not.toHaveBeenCalled();
  });

  it('creates an app password for a profile, and reads the mail settings or their absence', async () => {
    const settings = {
      imap: { host: 'dav.test', port: 993 },
      smtp: { host: 'dav.test', port: 465 },
      username: 'alice@acme.test',
    };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(json(201, { id: 'a', secret: 's', username: 'u', server: 'h' }))
      .mockResolvedValueOnce(json(200, { settings }))
      .mockResolvedValueOnce(json(200, { settings: null }));
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    await api.createAppPassword('Téléphone', 'mail');
    expect(JSON.parse(fetch.mock.calls[0]?.[1]?.body as string)).toEqual({
      label: 'Téléphone',
      profile: 'mail',
    });
    expect(await api.getMailSettings()).toEqual(settings);
    expect(await api.getMailSettings()).toBeNull();
  });

  it('searches the contacts with a cursor', async () => {
    const fetch = vi.fn(() => Promise.resolve(json(200, { items: [], next: null })));
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    await api.listContacts({ query: 'hélène', cursor: 'b2:1' });
    expect(calls(fetch)[0]?.url).toBe('/api/v1/contacts?query=h%C3%A9l%C3%A8ne&cursor=b2%3A1');
  });

  it('sends a .vcf file as is, as text/vcard', async () => {
    const fetch = vi.fn(() => Promise.resolve(json(200, { created: 1, skipped: 0, failed: [] })));
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    const file = new File(['BEGIN:VCARD'], 'android.vcf', { type: '' });
    await api.importContacts(file);
    const [call] = calls(fetch);
    expect(call?.url).toBe('/api/v1/contacts/imports');
    expect(call?.headers.get('content-type')).toBe('text/vcard');
    expect(call?.body).toBe(file);
  });
});

describe('drive preview calls (D-94)', () => {
  const NODE = '01a25215-ba26-7e56-9b98-a8af7abc7009';
  const call = async (response: Response) => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(response));
    const api = createApiClient({ auth: fakeAuth(), fetch, onUnauthenticated: vi.fn() });
    const result = await api.issueDrivePreview(NODE).catch((error: unknown) => error);
    const [url, init] = fetch.mock.calls[0] ?? [];
    return { result, url, method: init?.method };
  };

  it('asks for a viewer address', async () => {
    const link = {
      kind: 'pdf',
      url: 'https://content.example.org/v/pdf.html#t=abc',
      expiresAt: '2026-12-22T10:00:00.000Z',
    };
    const { result, url, method } = await call(json(200, link));
    expect(result).toEqual(link);
    expect(url).toBe(`/api/v1/drive/nodes/${NODE}/preview`);
    expect(method).toBe('POST');
  });

  const refusal = (status: number, slug: string, reason: unknown) =>
    json(
      status,
      { type: `/problems/${slug}`, title: 'T', status, reason },
      'application/problem+json',
    );

  it.each([
    [422, 'preview-unavailable', 'too-large'],
    [409, 'file-unscannable', 'too_large'],
  ])('keeps the reason of a %i refusal', async (status, slug, reason) => {
    const { result } = await call(refusal(status, slug, reason));
    expect(result).toBeInstanceOf(ApiError);
    expect((result as ApiError).type).toBe(`/problems/${slug}`);
    expect((result as ApiError).reason).toBe(reason);
  });

  it.each([['<b>texte libre</b>'], [12], ['x'.repeat(65)]])(
    'drops a reason that is not a short code (%s)',
    async (reason) => {
      const { result } = await call(refusal(422, 'preview-unavailable', reason));
      expect((result as ApiError).reason).toBeUndefined();
    },
  );
});

it('says when the mailbox turns out to be full, and only then (D-120)', async () => {
  const onMailboxFull = vi.fn();
  const answers = ['mailbox-full', 'quota-exceeded'];
  const fetch = vi.fn<typeof globalThis.fetch>(() =>
    Promise.resolve(problem(507, answers.shift() ?? 'unknown')),
  );
  const options = { auth: fakeAuth(), fetch, onUnauthenticated: vi.fn(), onMailboxFull };
  const api = createApiClient(options);
  await expect(api.getMe()).rejects.toMatchObject({ status: 507 });
  await expect(api.getMe()).rejects.toMatchObject({ status: 507 });
  expect(onMailboxFull).toHaveBeenCalledOnce();
});
