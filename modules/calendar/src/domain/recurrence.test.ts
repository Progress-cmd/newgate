import { describe, expect, it } from 'vitest';
import { canonical, follow, readRule, recurrence, ruleToJs, sameRule } from './recurrence.ts';
import { EndBeforeStartError } from './time.ts';

// Le 5 janvier 2027 est un mardi.
const START = '2027-01-05T09:00:00';
const rule = (over: Record<string, unknown> = {}) => ({
  frequency: 'weekly' as const,
  interval: 1,
  weekdays: ['tu' as const],
  firstDay: 'mo' as const,
  count: null,
  until: null,
  ...over,
});
const read = (js: Record<string, unknown>, start = START, allDay = false) =>
  readRule(js, start, allDay);

describe('recurrence input', () => {
  it('completes the short form that older pages send', () => {
    expect(recurrence.parse({ frequency: 'daily', until: null })).toEqual({
      frequency: 'daily',
      interval: 1,
      weekdays: [],
      firstDay: 'mo',
      count: null,
      until: null,
    });
  });

  it('refuses two ends, days outside a weekly rule, and numbers out of range', () => {
    const valid = (over: object) =>
      recurrence.safeParse({ frequency: 'weekly', until: null, ...over }).success;
    expect(valid({ count: 10, interval: 99, weekdays: ['mo', 'th'] })).toBe(true);
    expect(valid({ count: 10, until: '2027-02-01' })).toBe(false);
    expect(valid({ frequency: 'monthly', weekdays: ['mo'] })).toBe(false);
    for (const bad of [{ interval: 0 }, { interval: 100 }, { interval: 1.5 }]) {
      expect(valid(bad)).toBe(false);
    }
    for (const count of [0, 1000]) expect(valid({ count })).toBe(false);
    expect(valid({ weekdays: ['monday'] })).toBe(false);
  });
});

describe('recurrence rule', () => {
  it('writes only what differs from the plain rule', () => {
    expect(ruleToJs(rule(), START, false)).toEqual({
      '@type': 'RecurrenceRule',
      frequency: 'weekly',
    });
    expect(ruleToJs(rule({ interval: 2, weekdays: ['tu', 'fr'], count: 5 }), START, false)).toEqual(
      {
        '@type': 'RecurrenceRule',
        frequency: 'weekly',
        interval: 2,
        byDay: [{ day: 'tu' }, { day: 'fr' }],
        count: 5,
      },
    );
  });

  it('refuses a last day before the start', () => {
    expect(() => ruleToJs(rule({ until: '2027-01-04' }), START, false)).toThrow(
      EndBeforeStartError,
    );
  });

  it('reads what it writes', () => {
    for (const one of [
      rule(),
      rule({ interval: 3, weekdays: ['mo', 'tu', 'su'], until: '2027-06-30' }),
      rule({ frequency: 'monthly', weekdays: [], count: 12 }),
    ]) {
      expect(read(ruleToJs(one, START, false))).toEqual(one);
      expect(read(ruleToJs(one, '2027-01-05T00:00:00', true), '2027-01-05T00:00:00', true)).toEqual(
        one,
      );
    }
  });

  it('reads the rules phones write for the same thing', () => {
    expect(
      read({ frequency: 'weekly', interval: 2, firstDayOfWeek: 'su', byDay: [{ day: 'tu' }] }),
    ).toEqual(rule({ interval: 2, firstDay: 'su' }));
    expect(read({ frequency: 'monthly', byMonthDay: [5] })).toEqual(
      rule({ frequency: 'monthly', weekdays: [] }),
    );
    expect(read({ frequency: 'yearly', byMonthDay: [5], byMonth: ['1'] })).toEqual(
      rule({ frequency: 'yearly', weekdays: [] }),
    );
  });

  it('leaves alone every rule it could not write back', () => {
    for (const js of [
      { frequency: 'monthly', byDay: [{ day: 'tu', nthOfPeriod: 1 }] },
      { frequency: 'monthly', byMonthDay: [6] },
      { frequency: 'monthly', byMonthDay: [5, 20] },
      { frequency: 'yearly', byMonthDay: [5], byMonth: ['2'] },
      { frequency: 'monthly', byMonth: ['1'] },
      // Le 5 de chaque mois pour RFC 5545, le 5 janvier pour RFC 8984.
      { frequency: 'yearly', byMonthDay: [5] },
      { frequency: 'daily', byDay: [{ day: 'tu' }] },
      // Le jour du début n'est pas dans la règle : chaque logiciel l'entend à sa façon.
      { frequency: 'weekly', byDay: [{ day: 'mo' }, { day: 'th' }] },
      { frequency: 'weekly', count: 3, until: '2027-06-30T23:59:59' },
      { frequency: 'weekly', until: '2027-06-30T08:00:00' },
      { frequency: 'weekly', bySetPosition: [1] },
      { frequency: 'hourly' },
      { frequency: 'daily', interval: 100 },
      { frequency: 'daily', count: 1000 },
    ]) {
      expect(read(js), JSON.stringify(js)).toBeNull();
    }
  });
});

describe('first day of the week', () => {
  // Dimanche et mardi, une semaine sur deux : les dates changent selon le jour où commence la semaine.
  it('is kept when it decides the dates', () => {
    const js = {
      '@type': 'RecurrenceRule',
      frequency: 'weekly',
      interval: 2,
      firstDayOfWeek: 'su',
      byDay: [{ day: 'tu' }, { day: 'su' }],
    };
    const own = rule({ interval: 2, weekdays: ['tu', 'su'], firstDay: 'su' });
    expect(read(js)).toEqual(own);
    expect(ruleToJs(own, START, false)).toEqual(js);
    expect(sameRule(own, { ...own, firstDay: 'mo' })).toBe(false);
  });

  it('is not written, nor compared, every week', () => {
    const own = rule({ firstDay: 'su' });
    expect(ruleToJs(own, START, false)).not.toHaveProperty('firstDayOfWeek');
    expect(sameRule(own, rule())).toBe(true);
  });
});

describe('recurrence days', () => {
  it('puts the days in order, once each, that of the start being the default', () => {
    expect(canonical(rule({ weekdays: [] }), START)).toEqual(rule());
    expect(canonical(rule({ weekdays: ['fr', 'tu', 'fr'] }), START).weekdays).toEqual(['tu', 'fr']);
  });

  it('refuses days without that of the start', () => {
    expect(() => canonical(rule({ weekdays: ['mo'] }), START)).toThrow(RangeError);
  });

  it('follows the start to its new day', () => {
    const both = rule({ weekdays: ['tu', 'fr'] });
    expect(follow(both, START, '2027-01-06T09:00:00').weekdays).toEqual(['we', 'fr']);
    expect(follow(both, START, '2027-01-08T09:00:00').weekdays).toEqual(['fr']);
    expect(follow(both, START, '2027-01-12T09:00:00').weekdays).toEqual(['tu', 'fr']);
  });
});
