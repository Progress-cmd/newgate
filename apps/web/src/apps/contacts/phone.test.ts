import { describe, expect, it } from 'vitest';
import { telHref } from './phone.ts';

describe('telHref', () => {
  it.each([
    ['+33 6 12 34 56 78', 'tel:+33612345678'],
    ['+33 (0)6 12 34 56 78', 'tel:+33612345678'],
    ['01 23 45 67 89 poste 12', 'tel:0123456789'],
    ['+1 555 123 4567 ext. 9', 'tel:+15551234567'],
    ['+1 555 123 4567 x9', 'tel:+15551234567'],
    ['06 12 34 56 78;ext=3', 'tel:0612345678'],
  ])('dials %s as %s', (typed, href) => {
    expect(telHref(typed)).toBe(href);
  });
});
