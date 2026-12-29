import { describe, expect, it } from 'vitest';
import { birthdayFields, birthdayValue, formatBirthday } from './birthday.ts';

describe('birthday', () => {
  it('goes from the API to the fields and back, with or without a year', () => {
    for (const value of ['1985-04-12', '--02-29', '1984-02-29', '0099-01-01']) {
      expect(birthdayValue(birthdayFields(value))).toBe(value);
    }
    expect(birthdayValue(birthdayFields(undefined))).toBeNull();
  });

  it('refuses a date that does not exist or is not complete', () => {
    for (const [day, month, year] of [
      ['30', '02', ''],
      ['29', '02', '1985'],
      ['0', '01', ''],
      ['12', '', ''],
      ['', '04', '1985'],
      ['', '', '1985'],
      ['12', '04', '85'],
      ['12', '04', '0000'],
      ['x', '04', ''],
    ] as const) {
      expect(birthdayValue({ day, month, year }), `${day}/${month}/${year}`).toBeUndefined();
    }
  });

  it('writes it in the language of the reader', () => {
    expect(formatBirthday('1985-04-12', 'fr')).toBe('12 avril 1985');
    expect(formatBirthday('--02-29', 'fr')).toBe('29 février');
    expect(formatBirthday('--04-12', 'en')).toBe('April 12');
  });
});
