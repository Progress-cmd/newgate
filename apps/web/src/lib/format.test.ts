import { describe, expect, it } from 'vitest';
import { formatClock } from './format.ts';

describe('formatClock', () => {
  const at = new Date(2026, 11, 13, 15, 42).toISOString();

  it('writes the hour as French does, in the time zone of the reader', () => {
    expect(formatClock(at, 'fr')).toBe('15\u00a0h\u00a042');
    expect(formatClock(new Date(2026, 11, 13, 7, 5).toISOString(), 'fr')).toBe('7\u00a0h\u00a005');
  });

  it('follows the other languages', () => {
    expect(formatClock(at, 'en')).toBe(
      new Intl.DateTimeFormat('en', { timeStyle: 'short' }).format(new Date(at)),
    );
    expect(formatClock(at, 'en')).toMatch(/3:42\sPM/);
  });
});
