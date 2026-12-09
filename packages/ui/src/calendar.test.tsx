import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';
import { DateTimeField, layoutLanes, MonthGrid, TimeGrid } from './index.ts';

async function axeViolations(container: Element): Promise<string[]> {
  const results = await axe.run(container, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
    rules: { 'color-contrast': { enabled: false } },
  });
  return results.violations.map((v) => `${v.id}: ${v.help}`);
}

const WEEKDAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'].map(
  (long) => ({ long, short: long.slice(0, 3) }),
);

describe('MonthGrid', () => {
  const weeks = [0, 1].map((w) =>
    Array.from({ length: 7 }, (_, d) => {
      const n = w * 7 + d + 1;
      return {
        key: `d${String(n)}`,
        header: <span>{n}</span>,
        current: n === 3,
        outside: n > 10,
        children: n === 2 ? <button type="button">Dentiste</button> : undefined,
      };
    }),
  );

  it('is a table of weeks with the long weekday names in its column headers', async () => {
    const { container } = render(
      <MonthGrid caption="décembre 2026" weekdays={WEEKDAYS} weeks={weeks} />,
    );
    const table = screen.getByRole('table', { name: 'décembre 2026' });
    const headers = within(table).getAllByRole('columnheader');
    expect(headers.map((h) => h.textContent)).toEqual(
      WEEKDAYS.map((d) => expect.stringContaining(d.long) as unknown),
    );
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByRole('button', { name: 'Dentiste' })).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('marks today and dims the days of the other months', () => {
    render(<MonthGrid caption="décembre 2026" weekdays={WEEKDAYS} weeks={weeks} />);
    const cells = screen.getAllByRole('cell');
    expect(cells[2]?.getAttribute('aria-current')).toBe('date');
    expect(cells.filter((c) => c.hasAttribute('aria-current'))).toHaveLength(1);
    expect(cells[12]?.className).toContain('text-muted');
  });

  it('never clips the focus outline of a day, nor mistakes today for the focus', () => {
    render(<MonthGrid caption="décembre 2026" weekdays={WEEKDAYS} weeks={weeks} />);
    for (const cell of screen.getAllByRole('cell')) {
      expect(cell.className).not.toContain('overflow-hidden');
      expect(cell.className).not.toContain('outline');
    }
  });
});

describe('layoutLanes', () => {
  it('puts overlapping items side by side, and the next free item back in the first lane', () => {
    expect(
      layoutLanes([
        { startMinute: 0, endMinute: 60 },
        { startMinute: 30, endMinute: 90 },
        { startMinute: 90, endMinute: 120 },
      ]),
    ).toEqual([
      { lane: 0, lanes: 2 },
      { lane: 1, lanes: 2 },
      { lane: 0, lanes: 1 },
    ]);
  });

  it('gives every item at least 30 minutes, so that short ones stay 24 px targets', () => {
    expect(
      layoutLanes([
        { startMinute: 600, endMinute: 610 },
        { startMinute: 620, endMinute: 650 },
      ]),
    ).toEqual([
      { lane: 0, lanes: 2 },
      { lane: 1, lanes: 2 },
    ]);
  });

  it('keeps the input order and gives a minimum height to an instant', () => {
    expect(
      layoutLanes([
        { startMinute: 600, endMinute: 600 },
        { startMinute: 0, endMinute: 30 },
      ]),
    ).toEqual([
      { lane: 0, lanes: 1 },
      { lane: 0, lanes: 1 },
    ]);
  });
});

describe('TimeGrid', () => {
  const hours = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`);

  it('labels the hours, the days and the all-day row, and places items by their minutes', async () => {
    const { container } = render(
      <TimeGrid
        label="Semaine du 7 décembre"
        allDayLabel="Journée entière"
        hoursLabel="Heures de la journée"
        hours={hours}
        columns={[
          {
            key: 'mon',
            header: <span>lundi 7</span>,
            current: true,
            allDay: <button type="button">Séminaire</button>,
            items: [
              {
                key: 'a',
                startMinute: 600,
                endMinute: 660,
                children: <button type="button">Dentiste</button>,
              },
            ],
          },
          { key: 'tue', header: <span>mardi 8</span>, items: [] },
        ]}
      />,
    );
    const region = screen.getByRole('region', { name: 'Semaine du 7 décembre' });
    expect(within(region).getByText('13:00')).toBeTruthy();
    expect(within(region).getByText('Journée entière')).toBeTruthy();
    expect(within(region).getByRole('button', { name: 'Séminaire' })).toBeTruthy();
    const item = within(region).getByRole('button', { name: 'Dentiste' }).parentElement;
    expect(parseFloat(item?.style.top ?? '')).toBeCloseTo((600 / 1440) * 100, 3);
    expect(parseFloat(item?.style.height ?? '')).toBeCloseTo((60 / 1440) * 100, 3);
    // Le contour de focus du bouton (3 px, décalé de 2 px) n'est jamais coupé.
    expect(item?.className).not.toContain('overflow-hidden');
    const hoursRegion = within(region).getByRole('region', { name: 'Heures de la journée' });
    expect(hoursRegion.tabIndex).toBe(0);
    expect(within(region).getByText('lundi 7').closest('[aria-current]')).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('scrolls to the requested minute', () => {
    const scrollTo = vi.fn();
    Object.assign(HTMLElement.prototype, { scrollTo });
    render(
      <TimeGrid
        label="Jour"
        allDayLabel="Journée entière"
        hoursLabel="Heures de la journée"
        hours={hours}
        scrollToMinute={8 * 60}
        columns={[{ key: 'mon', header: <span>lundi</span>, items: [] }]}
      />,
    );
    expect(scrollTo).toHaveBeenCalled();
  });
});

describe('DateTimeField', () => {
  it('groups a labelled date and time under a legend, and hides the time for a whole day', () => {
    const onDateChange = vi.fn();
    const { rerender } = render(
      <DateTimeField
        legend="Début"
        dateLabel="Date"
        timeLabel="Heure"
        date="2026-12-08"
        time="10:00"
        onDateChange={onDateChange}
        onTimeChange={vi.fn()}
      />,
    );
    const group = screen.getByRole('group', { name: 'Début' });
    expect(within(group).getByLabelText<HTMLInputElement>('Date').type).toBe('date');
    expect(within(group).getByLabelText<HTMLInputElement>('Heure').value).toBe('10:00');
    rerender(
      <DateTimeField
        legend="Début"
        dateLabel="Date"
        timeLabel="Heure"
        date="2026-12-08"
        onDateChange={onDateChange}
        onTimeChange={vi.fn()}
      />,
    );
    expect(within(group).queryByLabelText('Heure')).toBeNull();
  });

  it('marks both inputs invalid and links them to the message', () => {
    render(
      <>
        <DateTimeField
          legend="Fin"
          dateLabel="Date"
          timeLabel="Heure"
          date="2026-12-08"
          time="09:00"
          invalid
          describedBy="err"
          onDateChange={vi.fn()}
          onTimeChange={vi.fn()}
        />
        <p id="err">La fin doit suivre le début.</p>
      </>,
    );
    for (const input of [screen.getByLabelText('Date'), screen.getByLabelText('Heure')]) {
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(input.getAttribute('aria-describedby')).toBe('err');
    }
  });
});
