import { describe, expect, it } from 'vitest';
import { formatAddresses, parseAddresses } from './addresses.ts';

describe('recipients typed as text', () => {
  it('reads addresses separated by commas, semicolons or new lines, with or without a name', () => {
    expect(
      parseAddresses('a@x.test, Bob Martin <b@x.test>; "Durand, Léa" <lea@x.test>\n c@x.test ,'),
    ).toEqual({
      valid: [
        { name: null, email: 'a@x.test' },
        { name: 'Bob Martin', email: 'b@x.test' },
        { name: 'Durand, Léa', email: 'lea@x.test' },
        { name: null, email: 'c@x.test' },
      ],
      invalid: [],
    });
    expect(parseAddresses('  ')).toEqual({ valid: [], invalid: [] });
  });

  it('names what is not an address', () => {
    expect(parseAddresses('bob, a@x.test, <b@x.test, c@d@x.test').invalid).toEqual([
      'bob',
      '<b@x.test, c@d@x.test',
    ]);
  });

  it('writes a list that it reads back unchanged', () => {
    const list = [
      { name: 'Durand, "Léa"', email: 'lea@x.test' },
      { name: '', email: 'a@x.test' },
      { name: 'Bob', email: 'b@x.test' },
    ];
    expect(formatAddresses(list)).toBe(
      '"Durand, \\"Léa\\"" <lea@x.test>, a@x.test, Bob <b@x.test>',
    );
    expect(parseAddresses(formatAddresses(list)).valid).toEqual([
      list[0],
      { name: null, email: 'a@x.test' },
      list[2],
    ]);
  });
});
