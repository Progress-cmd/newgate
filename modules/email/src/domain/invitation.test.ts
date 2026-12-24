import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_TITLE, readInvitationFile, replyFile, replyWords } from './invitation.ts';

const corpus = (name: string) =>
  readFileSync(
    new URL(`../../../../tools/compat/invitations/${name}-request.ics`, import.meta.url),
    'utf8',
  );
const NOW = new Date('2027-01-05T07:08:09.123Z');
const unfold = (ics: string) => ics.replaceAll('\r\n ', '').split('\r\n');
const reply = (ics: string, name = 'Alice Petit') => {
  const file = readInvitationFile(ics);
  if (file?.organizer == null) throw new Error('illisible');
  const { organizer } = file;
  return replyFile(
    { ...file, organizer },
    { as: 'alice@un.test', name, answer: 'accepted', now: NOW },
  );
};
const vevent = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
const calendar = (method: string, ...events: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', `METHOD:${method}`, ...events, 'END:VCALENDAR', ''].join(
    '\r\n',
  );
const PLAIN = [
  'UID:u1',
  'DTSTART:20270112T130000Z',
  'ORGANIZER:mailto:paul@example.org',
  'ATTENDEE:mailto:alice@un.test',
  'SUMMARY:Point',
];

describe('readInvitationFile', () => {
  it('reads who invites and who is invited, as each calendar writes them', () => {
    expect(readInvitationFile(corpus('google'))).toMatchObject({
      method: 'REQUEST',
      organizer: { name: 'Paul Martin', email: 'paul@example.org' },
      attendees: ['paul@example.org', 'alice@un.test'],
      title: 'Réunion de chantier',
      single: false,
    });
    expect(readInvitationFile(corpus('outlook'))).toMatchObject({
      organizer: { name: 'Durand, Zoé', email: 'zoe@example.com' },
      attendees: ['Alice@UN.test'],
      title: 'Point d’équipe',
    });
    expect(readInvitationFile(corpus('apple'))).toMatchObject({
      organizer: { name: 'Lina Roy', email: 'lina@example.net' },
      attendees: ['lina@example.net', 'alice@un.test'],
    });
  });

  it('never takes the attendee of an alarm for a guest', () => {
    expect(readInvitationFile(corpus('google'))?.attendees).not.toContain('victime@example.org');
  });

  it('has no organizer to answer when the file names two, or an address that is not one', () => {
    for (const lines of [
      [...PLAIN, 'ORGANIZER:mailto:autre@example.org'],
      PLAIN.map((l) => l.replace('mailto:paul@example.org', 'https://example.org/paul')),
      PLAIN.map((l) => l.replace('paul@example.org', 'paul@example.org,autre@example.org')),
      PLAIN.map((l) => l.replace('paul@example.org', 'paul%0D%0ABcc:x@example.org')),
      PLAIN.filter((l) => !l.startsWith('ORGANIZER')),
    ]) {
      expect(readInvitationFile(calendar('REQUEST', vevent(...lines)))?.organizer).toBeNull();
    }
  });

  it('tells a single date of a series from the series', () => {
    const one = vevent(...PLAIN, 'RECURRENCE-ID:20270119T130000Z');
    expect(readInvitationFile(calendar('REQUEST', one))?.single).toBe(true);
    const series = calendar('REQUEST', one, vevent(...PLAIN, 'RRULE:FREQ=WEEKLY'));
    expect(readInvitationFile(series)?.single).toBe(false);
  });

  it('refuses a file with several events, without a uid, or that is not a calendar', () => {
    const other = vevent(...PLAIN.map((l) => l.replace('UID:u1', 'UID:u2')));
    for (const ics of [
      calendar('REQUEST', vevent(...PLAIN), other),
      calendar('REQUEST', vevent(...PLAIN.slice(1))),
      calendar('REQUEST'),
      'bonjour',
      '',
    ]) {
      expect(readInvitationFile(ics)).toBeNull();
    }
  });

  it('refuses a file that another reader would split into other lines', () => {
    for (const lines of [
      [...PLAIN, 'X-A:1\rORGANIZER:mailto:autre@example.org'],
      [...PLAIN, 'ORGANIZER :mailto:autre@example.org'],
      [...PLAIN, '\u0000UID:u2'],
      [...PLAIN, 'begin\t:VEVENT'],
      PLAIN.map((l) => l.replace('UID:u1', `UID:${'u'.repeat(1_001)}`)),
      PLAIN.map((l) => l.replace('UID:u1', 'UID:u1\u0085ATTENDEE:mailto:x@example.org')),
    ]) {
      expect(readInvitationFile(calendar('REQUEST', vevent(...lines)))).toBeNull();
    }
  });

  it('keeps the title on one line and bounded', () => {
    const lines = PLAIN.map((l) =>
      l.replace('SUMMARY:Point', `SUMMARY:A\\nB\\, C\\\\D ${'x'.repeat(5_000)}`),
    );
    const title = readInvitationFile(calendar('REQUEST', vevent(...lines)))?.title ?? '';
    expect(title.startsWith('A B, C\\D xx')).toBe(true);
    expect(title).toHaveLength(MAX_TITLE);
  });

  it('reads a megabyte of hostile text quickly', () => {
    const started = performance.now();
    for (const junk of ['"', ';', 'a=', ' \r\n ', 'BEGIN:X\r\n']) {
      readInvitationFile(
        calendar('REQUEST', vevent(...PLAIN, `ATTENDEE;${junk.repeat(1_000_000 / junk.length)}`)),
      );
    }
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});

describe('replyFile', () => {
  it('answers the event it was asked about, for one guest only', () => {
    const lines = unfold(reply(corpus('google')));
    expect(lines).toEqual([
      'BEGIN:VCALENDAR',
      'PRODID:-//NewGate//NewGate//FR',
      'VERSION:2.0',
      'METHOD:REPLY',
      'BEGIN:VEVENT',
      'UID:4k1c9g6m8t2q5v7x@google.com',
      'DTSTAMP:20270105T070809Z',
      'ORGANIZER;CN="Paul Martin":mailto:paul@example.org',
      'ATTENDEE;PARTSTAT=ACCEPTED;CN="Alice Petit":mailto:alice@un.test',
      'SEQUENCE:0',
      'DTSTART:20270112T130000Z',
      'DTEND:20270112T140000Z',
      'SUMMARY:Réunion de chantier',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ]);
  });

  it('keeps the time zone its dates name', () => {
    const lines = unfold(reply(corpus('outlook')));
    expect(lines).toContain('TZID:Romance Standard Time');
    expect(lines).toContain('DTSTART;TZID=Romance Standard Time:20270105T100000');
    expect(lines.indexOf('END:VTIMEZONE')).toBeLessThan(lines.indexOf('BEGIN:VEVENT'));
    expect(lines).toContain('SEQUENCE:2');
  });

  const zoned = (zone: string[], id = 'Z') =>
    unfold(
      reply(
        calendar(
          'REQUEST',
          ['BEGIN:VTIMEZONE', `TZID:${id}`, ...zone, 'END:VTIMEZONE'].join('\r\n'),
          vevent(...PLAIN.map((l) => l.replace('DTSTART', `DTSTART;X-A=1;TZID="${id}"`))),
        ),
      ),
    );
  const STANDARD = [
    'BEGIN:STANDARD',
    'DTSTART:16010101T030000',
    'TZOFFSETFROM:+0200',
    'TZOFFSETTO:+0100',
    'RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10',
    'END:STANDARD',
  ];

  it('writes a time zone again from what it knows of it, and nothing else', () => {
    const lines = zoned(
      [...STANDARD.slice(0, 5), 'TZNAME:x', 'X-B:y', 'RDATE:mailto:x@example.org', 'END:STANDARD'],
      '(UTC+01:00) Paris',
    );
    expect(lines.slice(4, 13)).toEqual([
      'BEGIN:VTIMEZONE',
      'TZID:(UTC+01:00) Paris',
      ...STANDARD,
      'END:VTIMEZONE',
    ]);
    expect(lines).toContain('DTSTART;TZID="(UTC+01:00) Paris":20270112T130000Z');
  });

  it('lets no time zone carry a second event', () => {
    const second = [
      'BEGIN:VEVENT',
      'UID:u2',
      'ATTENDEE;PARTSTAT=DECLINED:mailto:alice@un.test',
      'END:VEVENT',
    ];
    // Des composants mal refermés : chaque lecteur en ferait autre chose.
    for (const zone of [
      ['BEGIN:A', 'END:VTIMEZONE', ...second, 'END:VTIMEZONE'],
      ['BEGIN:STANDARD', 'END:VTIMEZONE', ...second, 'BEGIN:VTIMEZONE', 'END:STANDARD'],
    ]) {
      expect(() => zoned(zone)).toThrow('illisible');
    }
    for (const zone of [
      [...STANDARD, ...second],
      ['BEGIN:STANDARD', ...second, 'END:STANDARD'],
    ]) {
      const text = zoned(zone).join('\n');
      expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
      expect(text).not.toMatch(/u2|DECLINED|BEGIN:A/);
    }
  });

  it('copies no value of the sender that is not of the expected form', () => {
    const lines = unfold(
      reply(
        calendar(
          'REQUEST',
          vevent(
            ...PLAIN.filter((l) => !l.startsWith('DTSTART')),
            `DTSTART;X-A=${'x'.repeat(900_000)}:20270112T130000Z`,
            'DTEND:demain',
            'SEQUENCE:1;2',
            'DURATION:PT1H',
          ),
        ),
      ),
    );
    expect(lines).toContain('DTSTART:20270112T130000Z');
    expect(lines).toContain('DURATION:PT1H');
    expect(lines.join('')).not.toMatch(/xx|demain|SEQUENCE/);
  });

  it('folds long lines at 75 bytes without cutting a character', () => {
    const ics = reply(
      calendar('REQUEST', vevent(...PLAIN.map((l) => l.replace('Point', 'é'.repeat(300))))),
    );
    for (const line of ics.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(unfold(ics)).toContain(`SUMMARY:${'é'.repeat(300)}`);
  });

  it('lets no name add a line or a parameter', () => {
    const lines = unfold(reply(corpus('google'), 'A"\r\nATTENDEE:mailto:x@example.org;b'));
    expect(lines.filter((l) => l.startsWith('ATTENDEE'))).toEqual([
      'ATTENDEE;PARTSTAT=ACCEPTED;CN="A ATTENDEE:mailto:x@example.org;b":mailto:alice@un.test',
    ]);
  });
});

describe('replyWords', () => {
  it('says the answer in the language of the interface', () => {
    expect(replyWords('declined', 'fr', 'Alice', 'Point')).toEqual({
      subject: 'Refusé : Point',
      text: 'Alice a refusé l’invitation « Point ».\n',
    });
    expect(replyWords('tentative', 'en', 'Alice', '')).toEqual({
      subject: 'Tentative: (no title)',
      text: 'Alice may attend “(no title)”.\n',
    });
  });
});
