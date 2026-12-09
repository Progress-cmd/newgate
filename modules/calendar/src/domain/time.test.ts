import { describe, expect, it } from 'vitest';
import {
  addDays,
  formatDuration,
  InvalidTimeZoneError,
  localToUtc,
  NonexistentLocalTimeError,
  parseDuration,
  shiftLocal,
  utcToLocal,
  validTimeZone,
} from './time.ts';

describe('time zones', () => {
  it('validates IANA names with Intl', () => {
    expect(validTimeZone('Europe/Paris')).toBe('Europe/Paris');
    expect(validTimeZone('UTC')).toBe('UTC');
    expect(() => validTimeZone('Mars/Olympus')).toThrow(InvalidTimeZoneError);
    expect(() => validTimeZone('')).toThrow(InvalidTimeZoneError);
  });

  it('keeps 10:00 in Paris on the day clocks go forward (28 March 2027)', () => {
    const start = localToUtc('2027-03-28T10:00:00', 'Europe/Paris');
    expect(start.toISOString()).toBe('2027-03-28T08:00:00.000Z');
    expect(utcToLocal(start, 'Europe/Paris')).toBe('2027-03-28T10:00:00');
  });

  it('shows 9:00 in New York on 16 March 2027 at 14:00 in Paris', () => {
    const start = localToUtc('2027-03-16T09:00:00', 'America/New_York');
    expect(utcToLocal(start, 'Europe/Paris')).toBe('2027-03-16T14:00:00');
  });

  it('refuses 02:30 in Paris on 28 March 2027, which does not exist', () => {
    expect(() => localToUtc('2027-03-28T02:30:00', 'Europe/Paris')).toThrow(
      NonexistentLocalTimeError,
    );
  });

  it('takes the first of the two 02:30 in Paris on 31 October 2027', () => {
    const first = localToUtc('2027-10-31T02:30:00', 'Europe/Paris');
    expect(first.toISOString()).toBe('2027-10-31T00:30:00.000Z');
  });

  it('handles the 30-minute shift of Australia/Lord_Howe', () => {
    // Heure d'été jusqu'au 4 avril 2027 à 2 h (+11), puis +10:30 ; 1:45 existe deux fois.
    expect(localToUtc('2027-01-10T12:00:00', 'Australia/Lord_Howe').toISOString()).toBe(
      '2027-01-10T01:00:00.000Z',
    );
    expect(localToUtc('2027-06-10T12:00:00', 'Australia/Lord_Howe').toISOString()).toBe(
      '2027-06-10T01:30:00.000Z',
    );
    expect(localToUtc('2027-04-04T01:45:00', 'Australia/Lord_Howe').toISOString()).toBe(
      '2027-04-03T14:45:00.000Z',
    );
    // Passage à l'heure d'été le 3 octobre 2027 à 2 h : 2:15 n'existe pas.
    expect(() => localToUtc('2027-10-03T02:15:00', 'Australia/Lord_Howe')).toThrow(
      NonexistentLocalTimeError,
    );
  });

  it('accepts a local time without seconds and refuses an invalid date', () => {
    expect(localToUtc('2027-01-15T08:30', 'UTC').toISOString()).toBe('2027-01-15T08:30:00.000Z');
    expect(() => localToUtc('2027-02-30T08:30:00', 'UTC')).toThrow(RangeError);
  });
});

describe('dates and durations', () => {
  it('adds days to a date across months and years', () => {
    expect(addDays('2027-01-15', 1)).toBe('2027-01-16');
    expect(addDays('2027-12-31', 1)).toBe('2028-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
  });

  it('shifts a wall time by nominal days and exact time', () => {
    expect(shiftLocal('2027-01-15T23:30:00', { days: 1, ms: 3_600_000 })).toBe(
      '2027-01-17T00:30:00',
    );
  });

  it('parses and formats JSCalendar durations', () => {
    expect(parseDuration('PT1H30M')).toEqual({ days: 0, ms: 5_400_000 });
    expect(parseDuration('P1D')).toEqual({ days: 1, ms: 0 });
    expect(parseDuration('P2W')).toEqual({ days: 14, ms: 0 });
    expect(parseDuration('P1DT2H')).toEqual({ days: 1, ms: 7_200_000 });
    expect(parseDuration('PT0S')).toEqual({ days: 0, ms: 0 });
    expect(() => parseDuration('1H')).toThrow(RangeError);
    expect(formatDuration({ days: 0, ms: 5_400_000 })).toBe('PT1H30M');
    expect(formatDuration({ days: 3, ms: 0 })).toBe('P3D');
    expect(formatDuration({ days: 0, ms: 0 })).toBe('PT0S');
    expect(formatDuration({ days: 0, ms: 90_061_000 })).toBe('PT25H1M1S');
  });
});
