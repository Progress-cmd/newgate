import { newId, parseTenantId } from '@newgate/platform';
import { StalwartResponseTooLargeError, StalwartUnavailableError } from '@newgate/module-mail';
import { describe, expect, it } from 'vitest';
import { createCalendarModule } from './calendar.ts';

type Deps = Parameters<typeof createCalendarModule>[0]['mail'];

/** Faux Stalwart : `count` événements, dont la description est donnée ; `refuse` rend un lot trop gros. */
function fake(
  count: number,
  description: string,
  refuse: (ids: string[]) => boolean = () => false,
) {
  const reads: string[][] = [];
  const running = { now: 0, most: 0 };
  const jmap = async (_ctx: unknown, _scope: string, _using: string[], calls: unknown[]) => {
    const [name, args] = calls[0] as [string, { ids?: string[] }];
    if (name === 'CalendarEvent/query') {
      running.now += 1;
      running.most = Math.max(running.most, running.now);
      return {
        methodResponses: [
          [name, { ids: Array.from({ length: count }, (_, i) => `e${String(i)}`) }],
        ],
      };
    }
    const ids = args.ids ?? [];
    reads.push(ids);
    await Promise.resolve();
    if (refuse(ids)) throw new StalwartResponseTooLargeError();
    if (ids.includes(`e${String(count - 1)}`)) running.now -= 1;
    const list = ids.map((id) => ({ id, title: id, start: '2027-01-05T09:00:00', description }));
    return { methodResponses: [[name, { list }]] };
  };
  const calendar = createCalendarModule({ mail: { jmap } as unknown as Deps });
  return { calendar, reads, running };
}
const ctx = { tenantId: parseTenantId(newId()), userId: newId() };
const search = (query: string) => ({ query, timeZone: 'UTC' });

describe('changing a series while a phone writes', () => {
  /** Faux Stalwart : le téléphone supprime une date juste avant la première écriture. */
  const series = (always = false) => {
    let state = 1;
    let gone: Record<string, unknown> | null = null;
    const written: Record<string, unknown>[] = [];
    const jmap = (_ctx: unknown, _scope: string, _using: string[], calls: unknown[]) => {
      const methodResponses = (calls as [string, Record<string, unknown>][]).map(([name, args]) => {
        if (name === 'CalendarEvent/get') {
          const js = {
            id: 'e',
            title: 'Cours',
            start: '2027-01-04T10:00:00',
            duration: 'PT1H',
            timeZone: 'Europe/Paris',
            recurrenceRule: { frequency: 'weekly' },
            recurrenceOverrides: gone,
          };
          return [name, { state: String(state), list: [js] }];
        }
        if (always || state === 1) {
          state += 1;
          gone = { '2027-01-11T10:00:00': { excluded: true } };
        }
        if (args.ifInState !== String(state)) return ['error', { type: 'stateMismatch' }];
        written.push((args.update as Record<string, Record<string, unknown>>).e ?? {});
        return [name, { updated: { e: null } }];
      });
      return Promise.resolve({ methodResponses });
    };
    return { calendar: createCalendarModule({ mail: { jmap } as unknown as Deps }), written };
  };
  const later = { start: '2027-01-04T09:00', end: '2027-01-04T10:00' };

  it('starts again from what the phone wrote', async () => {
    const { calendar, written } = series();
    await calendar.updateEvent(ctx, 'e', later);
    expect(written).toEqual([
      {
        start: '2027-01-04T09:00:00',
        recurrenceRule: { '@type': 'RecurrenceRule', frequency: 'weekly' },
        recurrenceOverrides: { '2027-01-11T09:00:00': { excluded: true } },
      },
    ]);
  });

  it('gives up without writing when the calendar never stops changing', async () => {
    const { calendar, written } = series(true);
    await expect(calendar.updateEvent(ctx, 'e', later)).rejects.toBeInstanceOf(
      StalwartUnavailableError,
    );
    expect(written).toEqual([]);
  });
});

describe('bounds of a search', () => {
  it('stops at ten million characters, and lets the server answer others meanwhile', async () => {
    const { calendar, reads } = fake(5000, 'é'.repeat(10_000));
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 1);
    const { items, truncated } = await calendar.searchEvents(ctx, search('e1'));
    clearInterval(timer);
    expect(truncated).toBe(true);
    expect(items.length).toBeGreaterThan(0);
    // 1 000 événements de 10 000 caractères : le reste n'est même pas lu.
    expect(reads.length).toBeLessThanOrEqual(3);
    expect(ticks).toBeGreaterThan(10);
  });

  it('skips an event too large by itself, and gives up after forty readings', async () => {
    const one = fake(600, '', (ids) => ids.includes('e7'));
    const found = await one.calendar.searchEvents(ctx, search('e59'));
    expect(found.items).toHaveLength(11);
    const all = fake(5000, '', () => true);
    expect(await all.calendar.searchEvents(ctx, search('e1'))).toEqual({
      items: [],
      truncated: true,
    });
    expect(all.reads.length).toBeLessThanOrEqual(41);
  });

  it('runs one search at a time per person', async () => {
    const { calendar, running } = fake(3, '');
    await Promise.all(['e1', 'e2', 'e'].map((q) => calendar.searchEvents(ctx, search(q))));
    expect(running.most).toBe(1);
  });
});
