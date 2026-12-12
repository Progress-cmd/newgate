import { describe, expect, it } from 'vitest';
import {
  BlobTooLargeError,
  NotFoundError,
  StalwartResponseTooLargeError,
  StalwartUnavailableError,
} from '../domain/errors.ts';
import { createJmapClient, internalUrl } from './jmap-client.ts';

const BASE = 'http://127.0.0.1:18090';

type Seen = { url: string; init: RequestInit };

function fakeFetch(respond: (url: string) => Response): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fn = (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    seen.push({ url, init });
    return Promise.resolve(respond(url));
  };
  return { fetch: fn, seen };
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

describe('internalUrl', () => {
  it('keeps the path of a public Stalwart URL and moves it onto the internal base (D-60)', () => {
    expect(internalUrl('https://dav.example.org/jmap/?x=1', BASE)).toBe(`${BASE}/jmap/?x=1`);
    expect(internalUrl('/jmap/upload/b/', BASE)).toBe(`${BASE}/jmap/upload/b/`);
  });
});

describe('createJmapClient', () => {
  it('reads the account from the session and posts calls to the internal base', async () => {
    const { fetch, seen } = fakeFetch((url) =>
      url.endsWith('/jmap/session')
        ? json({
            apiUrl: 'https://public.example/jmap/',
            primaryAccounts: { 'urn:ietf:params:jmap:calendars': 'b' },
          })
        : json({ methodResponses: [['Calendar/get', { list: [] }, 'c']] }),
    );
    const client = createJmapClient({ baseUrl: BASE, fetch });
    const session = await client.session('tok');
    expect(session.primaryAccounts['urn:ietf:params:jmap:calendars']).toBe('b');
    const result = await client.call(
      'tok',
      ['urn:ietf:params:jmap:core'],
      [['Calendar/get', {}, 'c']],
    );
    expect(result.methodResponses).toHaveLength(1);
    expect(seen.map((s) => s.url)).toEqual([`${BASE}/jmap/session`, `${BASE}/jmap/`]);
    expect(new Headers(seen[1]?.init.headers).get('authorization')).toBe('Bearer tok');
  });

  it('refuses a response larger than 5 MiB', async () => {
    const big = `{"methodResponses":[["x",{"p":"${'a'.repeat(5 * 2 ** 20)}"},"c"]]}`;
    const { fetch } = fakeFetch(() => new Response(big));
    const client = createJmapClient({ baseUrl: BASE, fetch });
    await expect(client.call('tok', [], [['x', {}, 'c']])).rejects.toBeInstanceOf(
      StalwartResponseTooLargeError,
    );
    // Un import (D-64) peut relever la limite pour la réponse de CalendarEvent/parse.
    const { fetch: again } = fakeFetch(() => new Response(big));
    const importer = createJmapClient({ baseUrl: BASE, fetch: again });
    const parsed = await importer.call('tok', [], [['x', {}, 'c']], {
      maxResponseBytes: 8 * 2 ** 20,
    });
    expect(parsed.methodResponses).toHaveLength(1);
  });

  it('reports Stalwart errors and network failures as unavailable, without the body', async () => {
    const failing = createJmapClient({
      baseUrl: BASE,
      fetch: fakeFetch(() => new Response('secret detail', { status: 500 })).fetch,
    });
    const error = await failing.call('tok', [], [['x', {}, 'c']]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StalwartUnavailableError);
    expect(String(error)).not.toContain('secret detail');
    const down = createJmapClient({
      baseUrl: BASE,
      fetch: () => Promise.reject(new Error('ECONNREFUSED')),
    });
    await expect(down.session('tok')).rejects.toBeInstanceOf(StalwartUnavailableError);
  });

  it('streams an upload to the internal upload URL and stops past the size limit', async () => {
    const { fetch: reply, seen } = fakeFetch(() =>
      json({ blobId: 'G1', size: 3, type: 'text/calendar' }),
    );
    const fetch: typeof reply = async (input, init) => {
      await new Response(init?.body).arrayBuffer();
      return reply(input, init);
    };
    const client = createJmapClient({ baseUrl: BASE, fetch });
    const body = (bytes: number) =>
      new Response(new Uint8Array(bytes)).body ?? new ReadableStream();
    const { blobId } = await client.upload('tok', 'b', body(3), 'text/calendar', 10);
    expect(blobId).toBe('G1');
    expect(seen[0]?.url).toBe(`${BASE}/jmap/upload/b/`);
    await expect(client.upload('tok', 'b', body(11), 'text/calendar', 10)).rejects.toBeInstanceOf(
      BlobTooLargeError,
    );
  });

  it('sends an upload as it arrives, without holding it in memory', async () => {
    const received: number[] = [];
    let produced = 0;
    const fetchLike = async (_url: unknown, init: RequestInit = {}) => {
      const reader = (init.body as ReadableStream<Uint8Array>).getReader();
      for (;;) {
        const { done } = await reader.read();
        if (done) break;
        received.push(produced);
      }
      return json({ blobId: 'G2' });
    };
    const client = createJmapClient({ baseUrl: BASE, fetch: fetchLike });
    const body = new ReadableStream<Uint8Array>(
      {
        pull(c) {
          produced++;
          if (produced > 20) c.close();
          else c.enqueue(new Uint8Array(10));
        },
      },
      { highWaterMark: 0 },
    );
    expect(await client.upload('tok', 'b', body, 'image/png', 1_000)).toEqual({ blobId: 'G2' });
    // Le premier morceau est parti avant que les suivants soient lus.
    expect(received[0]).toBeLessThan(5);
  });

  it('downloads a blob as a stream from the internal base; unknown gives NotFoundError', async () => {
    const { fetch, seen } = fakeFetch((url) =>
      url.includes('/G1/')
        ? new Response(new Uint8Array([1, 2, 3]), {
            headers: { 'content-type': 'image/png', 'content-length': '3' },
          })
        : new Response('not found: detail', { status: 404 }),
    );
    const client = createJmapClient({ baseUrl: BASE, fetch });
    const blob = await client.download('tok', 'b', 'G1');
    expect([blob.type, blob.size]).toEqual(['image/png', 3]);
    expect(new Uint8Array(await new Response(blob.body).arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    expect(seen[0]?.url).toMatch(new RegExp(`^${BASE}/jmap/download/b/G1/`));
    await expect(client.download('tok', 'b', 'G9')).rejects.toBeInstanceOf(NotFoundError);
  });
});
