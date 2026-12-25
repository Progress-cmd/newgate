import { describe, expect, it } from 'vitest';
import { mergeCalendars } from './export.ts';

const zone = (from: string, extra = '') =>
  `BEGIN:VTIMEZONE\r\nTZID:Europe/Paris\r\nBEGIN:STANDARD\r\nDTSTART:${from}\r\n${extra}END:STANDARD\r\nEND:VTIMEZONE\r\n`;
const event = (uid: string, lines = '') =>
  `BEGIN:VEVENT\r\nUID:${uid}\r\n${lines}BEGIN:VALARM\r\nACTION:DISPLAY\r\nEND:VALARM\r\nEND:VEVENT\r\n`;
const file = (...parts: string[]) =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Autre//EN\r\nMETHOD:REQUEST\r\n${parts.join('')}END:VCALENDAR\r\n`;

describe('mergeCalendars', () => {
  it('puts every object in one file, each time zone once, the one that starts first', () => {
    const merged = mergeCalendars('Perso, famille; \\o/', [
      file(zone('20260101T000000'), event('a')),
      file(zone('20201231T000000', 'TZNAME:CET\r\n'), event('b', 'SUMMARY:BEGIN:VEVENT\r\n')),
      file('BEGIN:VTODO\r\nUID:c\r\nEND:VTODO\r\n').replaceAll('\r\n', '\n'),
    ]);
    expect(merged).toBe(
      [
        'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//NewGate//NewGate//FR\r\n',
        'X-WR-CALNAME:Perso\\, famille\\; \\\\o/\r\n',
        zone('20201231T000000', 'TZNAME:CET\r\n'),
        event('a'),
        event('b', 'SUMMARY:BEGIN:VEVENT\r\n'),
        'BEGIN:VTODO\r\nUID:c\r\nEND:VTODO\r\n',
        'END:VCALENDAR\r\n',
      ].join(''),
    );
  });

  it('gives a valid file for an empty calendar', () => {
    expect(mergeCalendars('Vide', [])).toBe(
      'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//NewGate//NewGate//FR\r\nX-WR-CALNAME:Vide\r\nEND:VCALENDAR\r\n',
    );
  });

  it('never lets a name add a line, and folds a long one at 75 bytes', () => {
    const merged = mergeCalendars(`x\r\nBEGIN:VEVENT ${'é'.repeat(70)}`, []);
    expect(merged.split('\r\n')).not.toContain('BEGIN:VEVENT');
    for (const line of merged.split('\r\n')) {
      expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    }
    expect(merged.replaceAll('\r\n ', '')).toContain(`BEGIN:VEVENT ${'é'.repeat(70)}`);
  });

  it('refuses an object cut short rather than export part of it', () => {
    expect(() => mergeCalendars('x', ['BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\n'])).toThrow();
  });
});
