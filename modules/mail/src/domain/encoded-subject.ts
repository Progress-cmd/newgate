// Stalwart écrit l'objet d'une réponse d'absence tel quel dans l'en-tête (fait 57) : hors ASCII, il faut
// donc le lui donner déjà encodé (RFC 2047).

/** 75 caractères par mot au plus, enveloppe comprise : 45 octets en base64. */
const WORD_BYTES = 45;
const WORD = /=\?utf-8\?B\?([A-Za-z0-9+/=]*)\?=/g;
const WORDS_ONLY = /^=\?utf-8\?B\?[A-Za-z0-9+/=]*\?=(?: =\?utf-8\?B\?[A-Za-z0-9+/=]*\?=)*$/;

export function encodeSubject(subject: string): string {
  // Un objet qui ressemble à un mot encodé l'est aussi : il se relit comme il a été écrit.
  if (/^[\x20-\x7e]*$/.test(subject) && !subject.includes('=?')) return subject;
  const words: string[] = [];
  let word = '';
  for (const character of subject) {
    if (Buffer.byteLength(word + character) > WORD_BYTES) {
      words.push(word);
      word = '';
    }
    word += character;
  }
  words.push(word);
  return words.map((part) => `=?utf-8?B?${Buffer.from(part).toString('base64')}?=`).join(' ');
}

export function decodeSubject(stored: string): string {
  if (!WORDS_ONLY.test(stored)) return stored;
  return [...stored.matchAll(WORD)]
    .map(([, base64 = '']) => Buffer.from(base64, 'base64').toString())
    .join('');
}
