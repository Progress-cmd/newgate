import { describe, expect, it } from 'vitest';
import type { Contact } from '../../lib/api.ts';
import { toVcf } from './vcard.ts';

const HELENE: Contact = {
  id: 'c1',
  addressBookId: 'ab1',
  name: { given: 'Hélène', family: 'Durand; fils', full: 'Hélène Durand' },
  emails: [{ type: 'work', value: 'helene@example.org' }],
  phones: [{ type: 'mobile', value: '+33 6 12 34 56 78' }],
  groups: [],
  nickname: 'Lélé, Ln',
  title: 'Directrice',
  websites: ['https://a.example.org/?a=1,2'],
  birthday: '--02-29',
  addresses: [
    {
      type: 'home',
      street: '1, rue de la Paix',
      postcode: '75002',
      locality: 'Paris',
      country: 'France',
    },
    { type: 'work', box: 'BP 2', extra: 'Bât. C', street: '2 rue B' },
  ],
  organization: 'Durand',
  note: 'Une ligne\r\nEND:VCARD\u0007',
};

describe('toVcf', () => {
  it('writes every shown field, escaped', () => {
    expect(toVcf([HELENE]).split('\r\n')).toEqual([
      'BEGIN:VCARD',
      'VERSION:3.0',
      String.raw`N:Durand\; fils;Hélène;;;`,
      'FN:Hélène Durand',
      'EMAIL;TYPE=INTERNET,WORK:helene@example.org',
      'TEL;TYPE=CELL:+33 6 12 34 56 78',
      String.raw`ADR;TYPE=HOME:;;1\, rue de la Paix;Paris;;75002;France`,
      'ADR;TYPE=WORK:BP 2;Bât. C;2 rue B;;;;',
      'NICKNAME:Lélé,Ln',
      'ORG:Durand',
      'TITLE:Directrice',
      'BDAY:--02-29',
      'URL:https://a.example.org/?a=1,2',
      // Une note ne peut pas fermer la fiche ni en ouvrir une autre.
      String.raw`NOTE:Une ligne\nEND:VCARD`,
      'END:VCARD',
      '',
    ]);
  });

  it('folds long lines at 75 bytes without cutting a character, and keeps a lone full name', () => {
    const text = toVcf([
      { ...HELENE, name: { full: 'ACME' }, note: 'é'.repeat(200) },
      { ...HELENE, id: 'c2' },
    ]);
    const lines = text.split('\r\n');
    for (const line of lines) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(text.replaceAll('\r\n ', '')).toContain(`NOTE:${'é'.repeat(200)}`);
    expect(lines).toContain('N:;ACME;;;');
    expect(lines.filter((l) => l === 'BEGIN:VCARD')).toHaveLength(2);
  });
});
