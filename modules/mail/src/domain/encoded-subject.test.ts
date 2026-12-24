import { describe, expect, it } from 'vitest';
import { ABSENCE_SUBJECT_LENGTH } from './absence.ts';
import { decodeSubject, encodeSubject } from './encoded-subject.ts';

describe('encodeSubject', () => {
  it('leaves plain ASCII alone', () => {
    expect(encodeSubject('Away "today"')).toBe('Away "today"');
    expect(decodeSubject('Away "today"')).toBe('Away "today"');
  });

  it.each(['Réponse automatique', '=?utf-8?B?eA==?=', '不在'.repeat(50), '🏖️ été'.repeat(12)])(
    'gives back %s, in ASCII words of 75 characters at most',
    (subject) => {
      const encoded = encodeSubject(subject);
      expect(encoded).toMatch(/^[\x20-\x7e]+$/);
      for (const word of encoded.split(' ')) expect(word.length).toBeLessThanOrEqual(75);
      expect(decodeSubject(encoded)).toBe(subject);
    },
  );

  it('always fits: Stalwart refuses 512 bytes', () => {
    for (const character of ['é', '不', '🏖', 'a不']) {
      const longest = character.repeat(ABSENCE_SUBJECT_LENGTH).slice(0, ABSENCE_SUBJECT_LENGTH);
      expect(encodeSubject(longest).length, character).toBeLessThan(512);
    }
  });
});
