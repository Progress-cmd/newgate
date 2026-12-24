import { describe, expect, it } from 'vitest';
import { describeMessage, type MboxEntry, parseMailDate, readMbox } from './mbox.ts';

const text = (raw: Uint8Array) => new TextDecoder().decode(raw);
/** Fichier coupé en morceaux d'un nombre d'octets donné, comme un flux le rendrait. */
const file = (content: string | Uint8Array, chunk = 1e9): Pick<Blob, 'stream'> => {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  return {
    stream: () =>
      new ReadableStream({
        start(controller) {
          for (let i = 0; i < bytes.length; i += chunk) {
            controller.enqueue(bytes.slice(i, i + chunk));
          }
          controller.close();
        },
      }),
  };
};
async function all(source: Pick<Blob, 'stream'>, opts?: Parameters<typeof readMbox>[1]) {
  const entries: MboxEntry[] = [];
  for await (const entry of readMbox(source, opts)) entries.push(entry);
  return entries;
}
const FROM = 'From 1494@xxx Tue Mar 03 08:30:05 +0000 2015';

describe('readMbox', () => {
  const two = `${FROM}\r\nSubject: un\r\n\r\nBonjour\r\n>From ici\r\n>>From là\r\n\r\n${FROM}\nSubject: deux\n\nSalut\n`;

  it('splits the messages and restores what was escaped, whatever the chunks', async () => {
    for (const chunk of [1, 2, 7, 64, 1e9]) {
      const entries = await all(file(two, chunk));
      expect(entries.map((e) => text(e.raw))).toEqual([
        'Subject: un\r\n\r\nBonjour\r\nFrom ici\r\n>From là\r\n',
        'Subject: deux\r\n\r\nSalut\r\n',
      ]);
      expect(entries[0]?.envelope).toBe(FROM);
    }
  });

  it('does not split on a sentence that starts with "From"', async () => {
    const body = `${FROM}\n\nVoici\n\nFrom Paris with love\nFrom 1@x Tue Mar 03 08:30:05 +0000 2015\n`;
    expect(await all(file(body))).toHaveLength(1);
  });

  it('splits without a blank line when headers follow, whatever the chunks', async () => {
    const joined = `${FROM}\nSubject: un\n\nBonjour\n${FROM}\nSubject: deux\n\nSalut\n${FROM}\npas un en-tête\n`;
    for (const chunk of [1, 3, 64, 1e9]) {
      const entries = await all(file(joined, chunk));
      expect(entries.map((e) => text(e.raw))).toEqual([
        'Subject: un\r\n\r\nBonjour\r\n',
        `Subject: deux\r\n\r\nSalut\r\n${FROM}\r\npas un en-tête\r\n`,
      ]);
      expect(entries.at(-1)?.end).toBe(new TextEncoder().encode(joined).length);
    }
  });

  it('reads hostile envelopes and dates quickly', async () => {
    const start = performance.now();
    expect(parseMailDate('jan 1 '.repeat(42_000))).toBeNull();
    const line = `From x ${'1:11 '.repeat(12_000)}\n`;
    await all(file(`${FROM}\n\n${`\n${line}`.repeat(5)}`));
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('refuses a date the time zone moves out of range', () => {
    expect(parseMailDate('Thu, 31 Dec 2099 23:30:00 -0500')).toBeNull();
  });

  it('believes the marks of Thunderbird only without Gmail labels, and reads quoted labels', async () => {
    const [entry] = await all(
      file(`${FROM}\nX-Gmail-Labels: Inbox,\n "A, B"\nX-Mozilla-Status: 0009\n\na\n`),
    );
    expect(entry && describeMessage(entry)).toMatchObject({
      labels: ['Inbox', 'A, B'],
      mozilla: null,
    });
  });

  it('keeps a message cut short at the end of the file, and ignores what comes before the first', async () => {
    const entries = await all(file(`bruit\n${FROM}\nSubject: coup`));
    expect(entries.map((e) => text(e.raw))).toEqual(['Subject: coup']);
    expect(await all(file('pas une boîte\n'))).toEqual([]);
    expect(await all(file(''))).toEqual([]);
  });

  it('starts despite a byte order mark', async () => {
    expect(await all(file(`\uFEFF${FROM}\nSubject: a\n\nb\n`))).toHaveLength(1);
  });

  it('keeps only the start of a message that is too large, and goes on', async () => {
    const big = `${FROM}\nSubject: gros\n\n${'x'.repeat(5000)}\n\n${FROM}\nSubject: petit\n\nb\n`;
    const entries = await all(file(big, 100), { maxBytes: 1000 });
    expect(entries.map((e) => e.complete)).toEqual([false, true]);
    expect(entries[0]?.raw.length).toBe(1000);
    expect(entries[0]?.size).toBe(17 + 5000 + 2);
    expect(text(entries[1]?.raw ?? new Uint8Array())).toContain('petit');
  });

  it('holds a line without end in no more memory than the limit', async () => {
    const endless = `${FROM}\nSubject: a\n\n${'y'.repeat(5 * 2 ** 20)}`;
    const [entry] = await all(file(endless, 64 * 1024), { maxBytes: 1000 });
    expect(entry).toMatchObject({ complete: false });
    expect(entry?.raw.length).toBe(1000);
    expect(entry?.size).toBe(14 + 5 * 2 ** 20);
  });

  it('tells how far it has read', async () => {
    const entries = await all(file(two));
    expect(entries.at(-1)?.end).toBe(new TextEncoder().encode(two).length);
    expect(entries[0]?.end).toBe(
      new TextEncoder().encode(two.slice(0, two.lastIndexOf(FROM))).length,
    );
  });
});

describe('describeMessage', () => {
  const entry = (headers: string, envelope = FROM): MboxEntry => ({
    raw: new TextEncoder().encode(`${headers}\r\n\r\ncorps\r\nX-Gmail-Labels: faux\r\n`),
    envelope,
    complete: true,
    size: 0,
    end: 0,
  });

  it('reads the labels of Gmail, encoded and folded', () => {
    const message = describeMessage(
      entry(
        'X-Gmail-Labels: =?UTF-8?Q?Bo=C3=AEte_de_r=C3=A9ception,Travail/?=\r\n =?UTF-8?B?RmFjdHVyZXM=?=,"a, b",Non lus\r\nSubject: =?iso-8859-1?q?=E9t=E9?=',
      ),
    );
    expect(message.labels).toEqual(['Boîte de réception', 'Travail/Factures', 'a, b', 'Non lus']);
    expect(message.subject).toBe('été');
    expect(message.receivedAt).toBe('2015-03-03T08:30:05Z');
  });

  it('joins a letter cut between two encoded words', () => {
    expect(
      describeMessage(entry('Subject: =?utf-8?Q?a=C3?=\r\n =?utf-8?Q?=A9?= fin')).subject,
    ).toBe('aé fin');
  });

  it('knows a message without labels from one with an empty list', () => {
    expect(describeMessage(entry('Subject: a')).labels).toBeNull();
    expect(describeMessage(entry('X-Gmail-Labels:')).labels).toEqual([]);
  });

  it('reads the state kept by Thunderbird, whose envelope is the date of the download', () => {
    const headers = (status: string) =>
      `X-Mozilla-Status: ${status}\r\nReceived: from a by b;\r\n\tMon, 2 Feb 2015 10:00:00 +0100 (CET)\r\nReceived: from c; Sun, 1 Feb 2015 10:00:00 +0000\r\nDate: Sat, 31 Jan 2015 10:00:00 GMT`;
    const envelope = 'From - Tue Mar 03 08:30:05 2020';
    expect(describeMessage(entry(headers('0007'), envelope))).toMatchObject({
      mozilla: { seen: true, answered: true, flagged: true, expunged: false },
      receivedAt: '2015-02-02T09:00:00Z',
    });
    expect(describeMessage(entry(headers('0008'), envelope)).mozilla?.expunged).toBe(true);
    expect(describeMessage(entry('Subject: a')).mozilla).toBeNull();
  });

  it('falls back on the date written by the sender, then says it has none', () => {
    const date = 'Date: Sat, 31 Jan 2015 10:00:00 GMT';
    expect(describeMessage(entry(date, 'From x')).receivedAt).toBe('2015-01-31T10:00:00Z');
    expect(describeMessage(entry('Date: hier', 'From x')).receivedAt).toBeNull();
  });
});

describe('parseMailDate', () => {
  it.each([
    ['Tue Mar 03 08:30:05 +0000 2015', '2015-03-03T08:30:05Z'],
    ['Tue Mar  3 08:30:05 2015', '2015-03-03T08:30:05Z'],
    ['Tue, 3 Mar 2015 08:30 -0530', '2015-03-03T14:00:00Z'],
    ['3 Mar 15 08:30:05 EST', '2015-03-03T13:30:05Z'],
    ['3 Mar 98 08:30:05 GMT', '1998-03-03T08:30:05Z'],
    ['31 Feb 2015 08:30:05 GMT', null],
    ['3 Mar 1950 08:30:05 GMT', null],
    ['3 Mar 2015 25:30:05 GMT', null],
    ['', null],
  ])('%s', (value, expected) => {
    expect(parseMailDate(value)).toBe(expected);
  });
});
