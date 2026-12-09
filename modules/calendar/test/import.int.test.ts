// Import `.ics` contre un vrai Stalwart (D-64, US-2.1.6) : corpus fidèle à expected.json,
// idempotence, aucune invitation, aucun téléchargement, fichier malformé refusé en entier.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type MailContext, NotFoundError } from '@newgate/module-mail';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createCalendarImporter,
  type CalendarImporter,
  IMPORT_MAX_EVENTS,
  ImportTooLargeError,
  MalformedImportError,
} from '../src/index.ts';
import { type CalendarFixture, corpus, startCalendarFixture } from './support.ts';

let f: CalendarFixture;
let importer: CalendarImporter;

beforeAll(async () => {
  f = await startCalendarFixture();
  importer = createCalendarImporter({ mail: f.mail });
});
afterAll(async () => {
  await f.close();
});

const expected = JSON.parse(
  readFileSync(new URL('../../../tools/compat/calendar/expected.json', import.meta.url), 'utf8'),
) as {
  timeZone: string;
  files: Record<string, { title: string; start: string; end: string }[]>;
};

const bytes = (text: string) => new TextEncoder().encode(text);
const ics = (body: string, method = '') =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//NewGate//test//FR\r\n${method}${body}END:VCALENDAR\r\n`;
const vevent = (uid: string, extra = '', start = '20270301T100000Z') =>
  `BEGIN:VEVENT\r\n${uid === '' ? '' : `UID:${uid}\r\n`}DTSTAMP:20270101T000000Z\r\nDTSTART:${start}\r\nDTEND:20270301T110000Z\r\nSUMMARY:Événement ${uid}\r\n${extra}END:VEVENT\r\n`;

/** Fenêtres de 2027 de 62 jours au plus (D-65). */
const WINDOWS = [
  ['2027-01-01', '2027-03-01'],
  ['2027-03-01', '2027-05-01'],
  ['2027-05-01', '2027-07-01'],
  ['2027-07-01', '2027-09-01'],
  ['2027-09-01', '2027-11-01'],
  ['2027-11-01', '2028-01-01'],
] as const;

async function yearOf(ctx: MailContext) {
  const seen = new Map<string, { title: string; start: string; end: string }>();
  for (const [from, to] of WINDOWS) {
    const { items, truncated } = await f.calendar.listOccurrences(ctx, {
      from,
      to,
      timeZone: expected.timeZone,
    });
    expect(truncated).toBe(false);
    for (const o of items) seen.set(o.occurrenceId, { title: o.title, start: o.start, end: o.end });
  }
  return [...seen.values()].sort((a, b) =>
    a.start === b.start ? a.title.localeCompare(b.title) : a.start < b.start ? -1 : 1,
  );
}

const countOf = async (ctx: MailContext) =>
  (await f.calendar.listOccurrences(ctx, { from: '2027-01-01', to: '2027-03-01', timeZone: 'UTC' }))
    .items.length;

describe('calendar import: corpus', () => {
  for (const file of Object.keys(expected.files)) {
    it(`imports ${file} with the occurrences of expected.json, and twice without a duplicate`, async () => {
      const ctx = f.user();
      const first = await importer.importIcs(ctx, bytes(corpus(file)));
      expect(first.failed).toEqual([]);
      expect(first.created).toBeGreaterThan(0);
      expect(await yearOf(ctx)).toEqual(expected.files[file]);
      const again = await importer.importIcs(ctx, bytes(corpus(file)));
      expect(again).toEqual({ created: 0, skipped: first.created, failed: [] });
    });
  }
});

describe('calendar import: safety', () => {
  it('refuses 30 participants (maxAttendees) and sends no invitation for 20', async () => {
    const ctx = f.user();
    const people = (n: number) =>
      `ORGANIZER:mailto:boss@example.org\r\n${Array.from(
        { length: n },
        (_, i) => `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:p${String(i)}@example.org\r\n`,
      ).join('')}`;
    const since = Math.floor(Date.now() / 1000);
    const result = await importer.importIcs(
      ctx,
      bytes(ics(vevent('thirty', people(29)) + vevent('twenty', people(19)), 'METHOD:REQUEST\r\n')),
    );
    expect(result).toEqual({
      created: 1,
      skipped: 0,
      failed: [{ uid: 'thirty', reason: 'maxAttendees' }],
    });
    // Aucun message de planification : rien dans le journal de Stalwart sur iTIP, iMIP ou la file SMTP.
    const logs = execFileSync(
      'docker',
      ['logs', '--since', String(since), f.stalwart.containerId],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    expect(logs).not.toMatch(/itip|imip|schedul|queue|smtp|delivery/i);
  });

  it('never fetches the URL of an ATTACH', async () => {
    let hits = 0;
    const witness: Server = createServer((_req, res) => {
      hits += 1;
      res.end('pdf');
    });
    await new Promise<void>((resolve) => witness.listen(0, '127.0.0.1', resolve));
    const { port } = witness.address() as AddressInfo;
    try {
      const ctx = f.user();
      const result = await importer.importIcs(
        ctx,
        bytes(ics(vevent('attach', `ATTACH:http://127.0.0.1:${String(port)}/plan.pdf\r\n`))),
      );
      expect(result.created).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(hits).toBe(0);
    } finally {
      await new Promise((resolve) => witness.close(resolve));
    }
  });

  it('refuses a malformed file as a whole, and a file that is not iCalendar', async () => {
    const ctx = f.user();
    const broken = ics(vevent('good-1') + vevent('bad', '', 'garbage') + vevent('good-2'));
    await expect(importer.importIcs(ctx, bytes(broken))).rejects.toBeInstanceOf(
      MalformedImportError,
    );
    for (const text of ['hello, not a calendar', 'PK\u0003\u0004zip archive']) {
      await expect(importer.importIcs(ctx, bytes(text))).rejects.toBeInstanceOf(
        MalformedImportError,
      );
    }
    expect(await countOf(ctx)).toBe(0);
  });

  it(`refuses more than ${String(IMPORT_MAX_EVENTS)} events without importing any`, async () => {
    const ctx = f.user();
    const many = Array.from({ length: IMPORT_MAX_EVENTS + 1 }, (_, i) =>
      vevent(`n${String(i)}`),
    ).join('');
    await expect(importer.importIcs(ctx, bytes(ics(many)))).rejects.toBeInstanceOf(
      ImportTooLargeError,
    );
    expect(await countOf(ctx)).toBe(0);
  });
});

describe('calendar import: contents', () => {
  it('imports in batches of at most 500 (maxObjectsInSet)', async () => {
    const ctx = f.user();
    const many = Array.from({ length: 600 }, (_, i) => vevent(`b${String(i)}`)).join('');
    expect(await importer.importIcs(ctx, bytes(ics(many)))).toEqual({
      created: 600,
      skipped: 0,
      failed: [],
    });
  });

  it('counts a VTODO as skipped and keeps importing the events', async () => {
    const ctx = f.user();
    const todo =
      'BEGIN:VTODO\r\nUID:todo-1\r\nDTSTAMP:20270101T000000Z\r\nSUMMARY:Tâche\r\nEND:VTODO\r\n';
    expect(await importer.importIcs(ctx, bytes(ics(todo + vevent('ev-1'))))).toEqual({
      created: 1,
      skipped: 1,
      failed: [],
    });
  });

  it('gives an event without UID a stable one: a second import skips it', async () => {
    const ctx = f.user();
    const file = bytes(ics(vevent('')));
    expect((await importer.importIcs(ctx, file)).created).toBe(1);
    expect(await importer.importIcs(ctx, file)).toEqual({ created: 0, skipped: 1, failed: [] });
  });

  it('imports into the chosen calendar, and refuses an unknown one', async () => {
    const ctx = f.user();
    const [cal] = await f.calendar.listCalendars(ctx);
    expect((await importer.importIcs(ctx, bytes(ics(vevent('in-cal'))), cal?.id)).created).toBe(1);
    await expect(importer.importIcs(ctx, bytes(ics(vevent('x'))), 'zz')).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});
