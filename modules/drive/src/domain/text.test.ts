import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { looksLikeText } from './text.ts';

const utf16 = (text: string) => Buffer.from(`\ufeff${text}`, 'utf16le');

describe('looksLikeText (D-127)', () => {
  it.each<[string, Buffer]>([
    ['un texte vide', Buffer.alloc(0)],
    ['du texte simple', Buffer.from('bonjour\r\n\tà tous\n')],
    ['du Markdown accentué', Buffer.from('# Été\n\n- [x] œuvre — “fini” 🎉\n')],
    ['un ancien encodage de Windows', Buffer.from('D\xe9j\xe0 vu, c\x9cur, 5 \x80', 'latin1')],
    ['UTF-16, avec sa marque', utf16('Été')],
    ['UTF-16 gros-boutiste', utf16('Été').swap16()],
    ['UTF-8 avec sa marque', Buffer.from('\ufeffÉté')],
    ['un journal en couleurs et un saut de page', Buffer.from('\u001b[31mrouge\u001b[0m\f')],
    [
      'UTF-8 où un octet est faux',
      Buffer.concat([Buffer.from('ÉTÉ Á LA MER'), Buffer.from([0xe9])]),
    ],
    ['un fichier DOS et sa marque de fin', Buffer.from('fin\r\n\u001a')],
  ])('admet %s', (_name, bytes) => {
    expect(looksLikeText(bytes)).toBe(true);
  });

  it.each<[string, Buffer]>([
    ['un octet nul', Buffer.from('abc\0def')],
    ['un caractère de commande', Buffer.from('abc\u0007def')],
    ['un code que Windows n’emploie pas', Buffer.from('abc\x81\xe9', 'latin1')],
    ['la marque de fin de DOS au milieu', Buffer.from('a\u001ab')],
    ['des octets au hasard', randomBytes(4096)],
    ['une archive', Buffer.from('PK\u0003\u0004\u0014\0\0\0')],
    ['UTF-16 d’une longueur impaire', utf16('abc').subarray(0, 7)],
    ['UTF-16 au caractère nul', utf16('a\0b')],
  ])('refuse %s', (_name, bytes) => {
    expect(looksLikeText(bytes)).toBe(false);
  });

  it('admet un début coupé au milieu d’un caractère, seulement si la suite existe', () => {
    const cut = Buffer.from('aé').subarray(0, 2);
    // Sans suite, l'octet seul se lit « Ã » dans l'encodage de Windows : du texte aussi.
    expect(looksLikeText(cut, true)).toBe(true);
    expect(looksLikeText(Buffer.from('a🎉').subarray(0, 3), true)).toBe(true);
    // « 🎉 » coupé après 0x9f 0x8f : illisible dans l'encodage de Windows, mais la suite manque seulement.
    const flag = Buffer.from('a\u{1f3cf}').subarray(0, 4);
    expect(looksLikeText(flag, true)).toBe(true);
    expect(looksLikeText(flag)).toBe(false);
  });
});
