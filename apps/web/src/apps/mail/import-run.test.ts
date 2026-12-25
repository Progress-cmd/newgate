// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api.ts';
import { fakeMail } from './fake-mail.ts';
import type { Destination } from './import-plan.ts';
import { closeImport, type RunOptions, type RunProgress, runImport } from './import-run.ts';
import { type FixtureMessage, mboxFile } from './mbox-fixture.ts';

const slept = () => vi.fn(() => Promise.resolve());

async function start(
  messages: readonly FixtureMessage[],
  plan: Record<string, Destination>,
  over: Partial<RunOptions> = {},
  mail = fakeMail(0),
) {
  if (mail.imports.length === 0) await mail.api.startImport();
  const progress: RunProgress[] = [];
  const sleep = slept();
  const run = () =>
    runImport({
      api: mail.api,
      file: mboxFile('a.mbox', messages),
      plan: new Map(Object.entries(plan)),
      importId: 'i1',
      resumed: false,
      maxBytes: 1_000_000,
      signal: new AbortController().signal,
      onProgress: (p) => progress.push(p),
      whenResumed: () => Promise.resolve(),
      sleep,
      ...over,
    });
  return { mail, progress, sleep, run };
}
const INBOX_LABEL = { labels: 'Inbox' };
const INBOX = { 'role:inbox': { box: 'inbox' } };
const many = (count: number) =>
  Array.from({ length: count }, (): FixtureMessage => ({ labels: 'Inbox' }));

describe('runImport', () => {
  it('files each message in the folders of the plan, created with their parents', async () => {
    const { mail, run, progress } = await start(
      [
        { labels: 'Inbox,Unread,Clients/Acme' },
        { labels: 'Clients/Globex,Starred' },
        { labels: 'Drafts' },
        { labels: 'Spam' },
      ],
      {
        ...INBOX,
        'label:Clients/Acme': { create: ['Clients', 'Acme'] },
        'label:Clients/Globex': { create: ['Clients', 'Globex'] },
        'role:drafts': { box: 'drafts' },
      },
    );
    const { view, aside, twins } = await run();
    expect(twins).toBe(0);
    expect(view).toMatchObject({ state: 'done', imported: 3 });
    expect(aside.tooLarge.count).toBe(0);
    const idOf = (name: string) => mail.boxes.find((box) => box.name === name)?.id;
    expect(mail.boxes.find(({ name }) => name === 'Globex')?.parentId).toBe(idOf('Clients'));
    expect(mail.api.createMailbox).toHaveBeenCalledTimes(3);
    expect(mail.received).toMatchObject([
      { mailboxIds: ['inbox', idOf('Acme')], seen: false, receivedAt: '2020-12-24T09:00:00Z' },
      { mailboxIds: [idOf('Globex')], seen: true, flagged: true },
      { mailboxIds: ['drafts'], draft: true },
    ]);
    expect(progress.at(-1)).toEqual({ done: 3, part: 1, waiting: null });
  });

  it('never shares the trash with a lasting folder', async () => {
    const { mail, run } = await start([{ labels: 'Inbox,Old' }], {
      ...INBOX,
      'label:Old': { box: 'trash' },
    });
    await run();
    expect(mail.received[0]?.mailboxIds).toEqual(['inbox']);
  });

  it('cuts batches at 200 messages, and names those too large', async () => {
    const big = { labels: 'Inbox', subject: 'Énorme', body: 'x'.repeat(9000) };
    const { mail, run } = await start([...many(201), big], INBOX, { maxBytes: 5000 });
    expect((await run()).aside.tooLarge).toEqual({ count: 1, subjects: ['Énorme'] });
    expect(mail.api.importMessages).toHaveBeenCalledTimes(2);
    expect(mail.received).toHaveLength(201);
  });

  it('waits as long as the server asks, and through a lost connection', async () => {
    const { mail, run, sleep, progress } = await start(many(1), INBOX);
    mail.api.importMessages
      .mockRejectedValueOnce(new ApiError(503, '/problems/import-settling', 60))
      .mockRejectedValueOnce(new ApiError(0, '/problems/network'));
    expect((await run()).view.imported).toBe(1);
    expect(sleep.mock.calls.map(([ms]: unknown[]) => ms)).toEqual([60_000, 5000]);
    expect(progress.map(({ waiting }) => waiting)).toEqual(
      expect.arrayContaining(['server', 'network']),
    );
    expect(progress.at(-1)?.waiting).toBeNull();
  });

  it('gives up on a server that keeps failing', async () => {
    const { mail, run, sleep } = await start(many(1), INBOX);
    mail.api.importMessages.mockRejectedValue(new ApiError(500, 'about:blank'));
    await expect(run()).rejects.toMatchObject({ status: 500 });
    expect(mail.api.importMessages).toHaveBeenCalledTimes(8);
    expect(sleep.mock.calls.map(([ms]: unknown[]) => ms)).toEqual(
      [5, 10, 20, 40, 60, 60, 60].map((s) => s * 1000),
    );
  });

  it('stops at once when the mailbox is full: waiting makes no room (D-120)', async () => {
    const { mail, run, sleep } = await start(many(1), INBOX);
    mail.api.importMessages.mockRejectedValue(new ApiError(507, '/problems/mailbox-full'));
    await expect(run()).rejects.toMatchObject({ status: 507 });
    expect(mail.api.importMessages).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it.each([
    ['a refusal for slowness', new ApiError(408, '/problems/upload-too-slow'), 1],
    ['connections cut one after the other', new ApiError(0, '/problems/network'), 3],
  ])('halves a batch after %s', async (_what, error, times) => {
    const { mail, run } = await start(many(4), INBOX);
    for (let i = 0; i < times; i++) mail.api.importMessages.mockRejectedValueOnce(error);
    expect((await run()).view.imported).toBe(4);
    expect(mail.api.importMessages).toHaveBeenCalledTimes(times + 2);
  });

  it('sets aside the one message the plan of the person refuses', async () => {
    const { mail, run } = await start(
      [...many(2), { labels: 'Inbox', subject: 'Lourd', body: 'x'.repeat(3000) }],
      INBOX,
    );
    const receive = mail.api.importMessages.getMockImplementation();
    mail.api.importMessages.mockImplementation(async (id, batch) => {
      if (batch.size > 3000) throw new ApiError(413, '/problems/message-too-large');
      return receive?.(id, batch);
    });
    const { view, aside } = await run();
    expect(view.imported).toBe(2);
    expect(aside.tooLarge.subjects).toEqual(['Lourd']);
  });

  it('goes on past a message the connection never lets through, and one the server cannot read', async () => {
    const { mail, run } = await start(
      [...many(1), { ...INBOX_LABEL, subject: 'Lent' }, { ...INBOX_LABEL, subject: 'Illisible' }],
      INBOX,
    );
    const receive = mail.api.importMessages.getMockImplementation();
    mail.api.importMessages.mockImplementation(async (id, batch) => {
      const text = new TextDecoder().decode(await batch.arrayBuffer());
      if (text.includes('Lent')) throw new ApiError(408, '/problems/upload-too-slow');
      if (text.includes('Illisible')) throw new ApiError(400, '/problems/invalid-batch');
      return receive?.(id, batch);
    });
    const { view, aside } = await run();
    expect(view.imported).toBe(1);
    expect(aside.tooSlow).toEqual({ count: 1, subjects: ['Lent'] });
    expect(aside.unreadable).toEqual({ count: 1, subjects: ['Illisible'] });
  });

  it('waits as long as a relay is down', async () => {
    const { mail, run } = await start(many(1), INBOX);
    for (let i = 0; i < 30; i++) {
      mail.api.importMessages.mockRejectedValueOnce(new ApiError(502, 'about:blank'));
    }
    expect((await run()).view.imported).toBe(1);
  });

  it('files under a standard folder whatever its language, and accents written either way', async () => {
    const mail = fakeMail(0);
    const inbox = mail.boxes.find(({ role }) => role === 'inbox');
    if (inbox !== undefined) inbox.name = 'Boîte de réception';
    const { run } = await start(
      [{ labels: 'Inbox/Foo' }],
      { 'label:Inbox/Foo': { create: ['Inbox', 'Foo'] } },
      {},
      mail,
    );
    await run();
    expect(mail.boxes.find(({ name }) => name === 'Foo')?.parentId).toBe('inbox');
  });

  it('counts copies the server keeps once', async () => {
    const { mail, run } = await start(many(2), INBOX);
    mail.api.finishImport.mockResolvedValueOnce({
      ...{ id: 'i1', state: 'done', createdAt: '', imported: 1, existing: 0, refused: 0, kept: 0 },
    });
    expect((await run()).twins).toBe(1);
  });

  it('makes again a folder deleted meanwhile, but stops for one the person had chosen', async () => {
    const messages = [{ labels: 'A' }];
    const first = await start(messages, { 'label:A': { create: ['A'] } });
    const receive = first.mail.api.importMessages.getMockImplementation();
    first.mail.api.importMessages.mockImplementationOnce(async (id, batch) => {
      first.mail.boxes.splice(
        first.mail.boxes.findIndex(({ name }) => name === 'A'),
        1,
      );
      return receive?.(id, batch);
    });
    expect((await first.run()).view.imported).toBe(1);

    const second = await start(messages, { 'label:A': { box: 'pro' } });
    const receiveSecond = second.mail.api.importMessages.getMockImplementation();
    second.mail.api.importMessages.mockImplementationOnce(async (id, batch) => {
      second.mail.boxes.splice(
        second.mail.boxes.findIndex((box) => box.id === 'pro'),
        1,
      );
      return receiveSecond?.(id, batch);
    });
    await expect(second.run()).rejects.toMatchObject({ status: 404 });
    expect(second.mail.received).toEqual([]);
  });

  it('resumes without sending again what the server has', async () => {
    const mail = fakeMail(0);
    await (await start(many(2), INBOX, {}, mail)).run();
    const again = await start(many(3), INBOX, { resumed: true }, mail);
    const { view } = await again.run();
    expect(view).toMatchObject({ imported: 3, existing: 0 });
    expect(again.progress.at(-1)?.done).toBe(3);
  });

  it('sends nothing during a pause, and stops when asked', async () => {
    const stop = new AbortController();
    let resume: () => void = () => undefined;
    const paused = new Promise<void>((resolve) => (resume = resolve));
    const { mail, run } = await start(many(1), INBOX, {
      signal: stop.signal,
      whenResumed: () => paused,
    });
    const running = run();
    await Promise.resolve();
    expect(mail.api.listMailboxes).not.toHaveBeenCalled();
    stop.abort();
    resume();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    expect(mail.api.importMessages).not.toHaveBeenCalled();
  });
});

describe('closeImport', () => {
  const { signal } = new AbortController();
  it('asks again until everything is taken back, a busy server included', async () => {
    const { api } = fakeMail(0);
    await api.startImport();
    api.cancelImport.mockRejectedValueOnce(new ApiError(429, '/problems/rate-limited', 7));
    const sleep = slept();
    expect((await closeImport(() => api.cancelImport('i1'), signal, sleep)).state).toBe(
      'cancelled',
    );
    expect(api.cancelImport).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledWith(7000, signal);
  });

  it('reports a refusal at once', async () => {
    const { api } = fakeMail(0);
    await expect(closeImport(() => api.cancelImport('x'), signal, slept())).rejects.toMatchObject({
      status: 404,
    });
  });
});
