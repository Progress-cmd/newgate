import { describe, expect, it } from 'vitest';
import { absenceRequest, absenceView, startOfDay, windowOf } from './absence.ts';

const PARIS = 'Europe/Paris';
const base = {
  firstDay: '2026-08-03',
  lastDay: '2026-08-14',
  timeZone: PARIS,
  subject: 'Absente',
  text: 'De retour le 17.',
};

describe('startOfDay', () => {
  it.each([
    ['2026-08-03', PARIS, '2026-08-02T22:00:00.000Z'],
    ['2026-01-05', PARIS, '2026-01-04T23:00:00.000Z'],
    ['2026-08-03', 'Pacific/Kiritimati', '2026-08-02T10:00:00.000Z'],
    ['2026-08-03', 'Pacific/Pago_Pago', '2026-08-03T11:00:00.000Z'],
    ['2026-08-03', 'Asia/Kathmandu', '2026-08-02T18:15:00.000Z'],
    // L'heure d'été commence à minuit : ce jour commence à 1 h.
    ['2026-04-24', 'Africa/Cairo', '2026-04-23T22:00:00.000Z'],
  ])('%s in %s', (day, zone, expected) => {
    expect(startOfDay(day, zone).toISOString()).toBe(expected);
  });
});

describe('windowOf', () => {
  it('includes both days, whole', () => {
    expect(windowOf(base)).toEqual({
      from: new Date('2026-08-02T22:00:00Z'),
      to: new Date('2026-08-14T21:59:59Z'),
    });
  });

  it('follows a change of offset inside the absence', () => {
    // L'heure d'hiver revient le 25 octobre 2026 : le dernier jour dure 25 heures.
    expect(windowOf({ ...base, firstDay: '2026-10-25', lastDay: '2026-10-25' })).toEqual({
      from: new Date('2026-10-24T22:00:00Z'),
      to: new Date('2026-10-25T22:59:59Z'),
    });
  });

  it('may have no end', () => {
    expect(windowOf({ ...base, lastDay: null }).to).toBeNull();
  });
});

describe('absenceRequest', () => {
  const ok = (change: object) => absenceRequest.safeParse({ ...base, ...change }).success;

  it('takes a day, a zone, a subject and a text that all exist', () => {
    expect(ok({})).toBe(true);
    expect(ok({ lastDay: null })).toBe(true);
    expect(ok({ lastDay: base.firstDay })).toBe(true);
    expect(ok({ lastDay: '2026-08-02' })).toBe(false);
    expect(ok({ firstDay: '2026-02-30' })).toBe(false);
    expect(ok({ timeZone: 'Europe/Nulle-Part' })).toBe(false);
    expect(ok({ subject: '  ' })).toBe(false);
    expect(absenceRequest.parse({ ...base, subject: 'a\r\nBcc:\tx@y.test ' }).subject).toBe(
      'a Bcc: x@y.test',
    );
    expect(ok({ subject: 'x'.repeat(101) })).toBe(false);
    // Une année mal tapée : la borne serait ignorée par Stalwart.
    expect(ok({ firstDay: '0026-08-03' })).toBe(false);
    expect(ok({ lastDay: '2206-08-03' })).toBe(false);
    expect(ok({ text: ' \n ' })).toBe(false);
  });

  it('counts the text in bytes, as Stalwart does (fait 56)', () => {
    expect(ok({ text: 'x'.repeat(2000) })).toBe(true);
    expect(ok({ text: 'x'.repeat(2001) })).toBe(false);
    expect(ok({ text: 'é'.repeat(1001) })).toBe(false);
    expect(absenceRequest.parse({ ...base, text: ' a\r\nb \n' }).text).toBe('a\nb');
  });
});

describe('absenceView', () => {
  const stored = {
    isEnabled: true,
    fromDate: '2026-08-02T22:00:00Z',
    toDate: '2026-08-14T21:59:59Z',
    subject: 'Absente',
    textBody: 'De retour le 17.',
  };
  const at = (now: string, change: object = {}) =>
    absenceView({ ...stored, ...change }, PARIS, new Date(now));

  it('gives the days back, and says whether it is on today', () => {
    expect(at('2026-08-05T12:00:00Z')).toEqual({
      state: 'active',
      firstDay: base.firstDay,
      lastDay: base.lastDay,
      subject: base.subject,
      text: base.text,
      timeZone: PARIS,
    });
    expect(at('2026-08-02T21:59:59Z').state).toBe('planned');
    expect(at('2026-08-14T21:59:59Z').state).toBe('active');
    expect(at('2026-08-14T22:00:00Z').state).toBe('off');
    expect(at('2026-08-05T12:00:00Z', { isEnabled: false }).state).toBe('off');
    expect(at('2027-08-05T12:00:00Z', { toDate: null })).toMatchObject({
      state: 'active',
      lastDay: null,
    });
  });

  it('reads an answer never written', () => {
    const empty = { isEnabled: false, fromDate: null, toDate: null, subject: null, textBody: null };
    expect(absenceView(empty, null, new Date())).toEqual({
      state: 'off',
      firstDay: null,
      lastDay: null,
      subject: '',
      text: '',
      timeZone: null,
    });
  });
});
