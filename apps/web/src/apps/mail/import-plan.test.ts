// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fakeMail } from './fake-mail.ts';
import {
  firstPlan,
  MAX_SOURCES,
  pathOf,
  proposed,
  type Scan,
  scanFile,
  stateOf,
  TooManyLabelsError,
} from './import-plan.ts';
import { mboxFile } from './mbox-fixture.ts';

const scan = (file: File, maxBytes = 1_000_000): Promise<Scan> =>
  scanFile(file, { maxBytes, signal: new AbortController().signal, onProgress: () => undefined });
const seen = ({ sources }: Scan) =>
  sources.map(({ role, label, count }) => `${role ?? label}:${String(count)}`);

describe('scanFile', () => {
  it('counts messages per folder label, in French and in English, and ignores states', async () => {
    const found = await scan(
      mboxFile('Tous les messages.mbox', [
        { labels: 'Boîte de réception,Non lus,Factures' },
        { labels: 'Inbox,Starred,Category promotions' },
        { labels: 'Messages envoyés,Ouvert' },
        { labels: 'Important,Catégorie : Réseaux sociaux' },
      ]),
    );
    expect(seen(found)).toEqual(['inbox:2', 'sent:1', 'archive:1', 'Factures:1']);
    expect(found.messages).toBe(4);
    expect(found.ignored).toContain('Non lus');
    expect(found.ignored).toContain('Category promotions');
  });

  it('reads the states of a real French export, seen on 2026-12-24', async () => {
    const found = await scan(
      mboxFile('a.mbox', [
        { labels: 'Messages archivés,Ouvert,Favoris,Clients/Acme' },
        { labels: 'Messages archivés,Messages envoyés' },
        { labels: 'Corbeille,Ouvert,Clients/Acme' },
      ]),
    );
    expect(seen(found)).toEqual(['sent:1', 'Clients/Acme:1', 'trash:1']);
    const labels = ['Messages archivés', 'Favoris'];
    expect(stateOf({ labels, mozilla: null, receivedAt: null, subject: '' }).flagged).toBe(true);
  });

  it('keeps a message of the trash or of junk out of its other folders', async () => {
    const found = await scan(
      mboxFile('a.mbox', [
        { labels: 'Corbeille,Factures' },
        { labels: 'Spam,Inbox' },
        { labels: 'Spam,Trash' },
      ]),
    );
    expect(seen(found)).toEqual(['junk:1', 'trash:2']);
  });

  it('takes the name of the file without labels, and skips deleted and too large messages', async () => {
    const found = await scan(
      mboxFile('Éléments envoyés', [
        { headers: 'X-Mozilla-Status: 0001' },
        { headers: 'X-Mozilla-Status: 0009' },
        { body: 'x'.repeat(5000) },
      ]),
      4000,
    );
    expect(seen(found)).toEqual(['sent:2']);
    expect(found).toMatchObject({ messages: 1, tooLarge: 1, deleted: 1 });
    expect(seen(await scan(mboxFile('Voisins.mbox', [{}])))).toEqual(['Voisins:1']);
  });

  it('stops when asked, even in a file without any message', async () => {
    const stop = new AbortController();
    const reading = scanFile(new File(['x\n'.repeat(500_000)], 'archive.zip'), {
      maxBytes: 100,
      signal: stop.signal,
      onProgress: () => {
        stop.abort();
      },
    });
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('refuses a file made of endless labels, and stops when asked', async () => {
    const labels = Array.from({ length: MAX_SOURCES + 1 }, (_, i) => `L${String(i)}`).join(',');
    await expect(scan(mboxFile('a.mbox', [{ labels }]))).rejects.toThrow(TooManyLabelsError);
    const stop = AbortSignal.abort();
    await expect(
      scanFile(mboxFile('a.mbox', [{}]), {
        maxBytes: 100,
        signal: stop,
        onProgress: () => undefined,
      }),
    ).rejects.toThrow();
  });
});

describe('destinations', () => {
  it('cleans names into a path the server accepts', () => {
    expect(pathOf(' Projets / 2026\u202E\n/')).toEqual(['Projets', '2026']);
    expect(pathOf('/')).toEqual(['Import']);
    // Mêmes règles que `mailboxName` de `modules/email/src/http/routes.ts`.
    expect(pathOf('a\\b')).toEqual(['a-b']);
    expect(pathOf(Array(15).fill('a').join('/'))).toHaveLength(10);
    expect(pathOf('é'.repeat(5000))[0]).toHaveLength(100);
    expect(new TextEncoder().encode(pathOf('漢'.repeat(100))[0]).length).toBeLessThanOrEqual(255);
  });

  it('proposes the standard folder, the one of the same path, else a new one', () => {
    const { boxes } = fakeMail(0);
    boxes.push({ id: 'y', role: null, name: '2026', parentId: 'pro', total: 0, unread: 0 });
    const source = (label: string, role: 'sent' | 'trash' | null = null) => ({
      key: label,
      label,
      role,
      count: 1,
    });
    expect(proposed(source('Sent', 'sent'), boxes)).toEqual({ box: 'sent' });
    expect(proposed(source('projets/2026'), boxes)).toEqual({ box: 'y' });
    expect(proposed(source('Inbox/Clients'), boxes)).toEqual({ create: ['Inbox', 'Clients'] });
    boxes.push({ id: 'c', role: null, name: 'Été', parentId: 'inbox', total: 0, unread: 0 });
    expect(proposed(source('INBOX/E\u0301te\u0301'), boxes)).toEqual({ box: 'c' });
    expect(proposed(source('Projets/2027'), boxes)).toEqual({ create: ['Projets', '2027'] });
    const plan = firstPlan(
      {
        messages: 2,
        tooLarge: 0,
        deleted: 0,
        ignored: [],
        sources: [source('A'), source('Trash', 'trash')],
      },
      boxes,
    );
    expect([...plan.keys()]).toEqual(['A']);
  });
});
