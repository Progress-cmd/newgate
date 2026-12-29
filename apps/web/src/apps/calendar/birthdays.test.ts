import { describe, expect, it } from 'vitest';
import { birthdaysIn } from './birthdays.ts';
import { Temporal } from './temporal.ts';

const days = (from: string, to: string) => ({
  from: Temporal.PlainDate.from(from),
  to: Temporal.PlainDate.from(to),
});
const on = (birthday: string, from: string, to: string) =>
  birthdaysIn([{ contactId: 'c1', name: 'Léa', birthday }], days(from, to)).map(
    ({ date, age }) => `${date.toString()} ${String(age)}`,
  );

describe('birthdaysIn', () => {
  it('comes back every year, with the age reached when the year is known', () => {
    expect(on('1985-04-12', '2026-03-30', '2026-05-04')).toEqual(['2026-04-12 41']);
    expect(on('--04-12', '2027-03-29', '2027-05-03')).toEqual(['2027-04-12 null']);
  });

  it('stays inside the days shown, the last one excluded', () => {
    expect(on('--04-12', '2026-04-12', '2026-04-13')).toHaveLength(1);
    expect(on('--04-12', '2026-04-11', '2026-04-12')).toEqual([]);
  });

  it('sees both years of a period that crosses the new year', () => {
    expect(on('--01-02', '2026-12-28', '2027-02-01')).toEqual(['2027-01-02 null']);
    expect(on('--12-30', '2026-12-28', '2027-02-01')).toEqual(['2026-12-30 null']);
  });

  it('moves the 29th of February to the 28th when there is none', () => {
    expect(on('--02-29', '2027-02-01', '2027-03-08')).toEqual(['2027-02-28 null']);
    expect(on('2000-02-29', '2028-02-01', '2028-03-08')).toEqual(['2028-02-29 28']);
  });

  it('starts at birth, without an age on that day', () => {
    expect(on('2026-04-12', '2025-04-01', '2025-05-01')).toEqual([]);
    expect(on('2026-04-12', '2026-04-01', '2026-05-01')).toEqual(['2026-04-12 null']);
    expect(on('2026-04-12', '2027-04-01', '2027-05-01')).toEqual(['2027-04-12 1']);
  });
});
