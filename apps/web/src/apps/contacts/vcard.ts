// Export de contacts en vCard 3.0, le format le plus répandu. Un anniversaire sans année y est écrit `--MM-JJ`,
// comme le fait Android : la norme 3.0 ne prévoit rien pour ce cas. Il porte ce que la
// fiche montre ; la photo et les champs que NewGate n'affiche pas n'y sont pas.
import type { Contact } from '../../lib/api.ts';
import { downloadText } from '../../lib/download.ts';

const EMAIL = { home: 'INTERNET,HOME', work: 'INTERNET,WORK', other: 'INTERNET' } as const;
const PHONE = { mobile: 'CELL', home: 'HOME', work: 'WORK', fax: 'FAX', other: 'VOICE' } as const;
const ADDRESS = { home: ';TYPE=HOME', work: ';TYPE=WORK', other: '' } as const;
/** Octets par ligne, hors fin de ligne (RFC 2426). */
const LINE = 75;

const escape = (value: string) =>
  value
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex -- un caractère de contrôle casserait la ligne.
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .replace(/[\\;,]/g, '\\$&')
    .replace(/\n/g, '\\n');

/** Ligne coupée tous les 75 octets, jamais au milieu d'un caractère. */
function fold(line: string): string {
  const encoder = new TextEncoder();
  let out = '';
  let size = 0;
  for (const char of line) {
    const bytes = encoder.encode(char).length;
    if (size + bytes > LINE) {
      out += '\r\n ';
      size = 1;
    }
    out += char;
    size += bytes;
  }
  return `${out}\r\n`;
}

/** Une adresse web garde ses virgules : seul ce qui casserait la ligne est retiré. */
const uri = (value: string) =>
  // eslint-disable-next-line no-control-regex -- idem.
  value.replace(/[\u0000-\u001f\u007f]/g, '');

function cardOf(contact: Contact): string {
  const { name, emails, phones, addresses, nickname, title, websites, birthday } = contact;
  const { organization, note, groups } = contact;
  return [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `N:${escape(name.family ?? '')};${escape(name.given ?? (name.family === undefined ? name.full : ''))};;;`,
    `FN:${escape(name.full)}`,
    ...emails.map((e) => `EMAIL;TYPE=${EMAIL[e.type]}:${escape(e.value)}`),
    ...phones.map((p) => `TEL;TYPE=${PHONE[p.type]}:${escape(p.value)}`),
    ...addresses.map((a) => {
      const parts = [a.box, a.extra, a.street, a.locality, a.region, a.postcode, a.country];
      return `ADR${ADDRESS[a.type]}:${parts.map((part) => escape(part ?? '')).join(';')}`;
    }),
    ...(nickname === undefined
      ? []
      : [
          `NICKNAME:${nickname
            .split(',')
            .map((n) => escape(n.trim()))
            .join(',')}`,
        ]),
    ...(organization === undefined ? [] : [`ORG:${escape(organization)}`]),
    ...(title === undefined ? [] : [`TITLE:${escape(title)}`]),
    ...(birthday === undefined ? [] : [`BDAY:${birthday}`]),
    ...websites.map((site) => `URL:${uri(site)}`),
    ...(groups.length === 0 ? [] : [`CATEGORIES:${groups.map(escape).join(',')}`]),
    ...(note === undefined ? [] : [`NOTE:${escape(note)}`]),
    'END:VCARD',
  ]
    .map(fold)
    .join('');
}

export const toVcf = (contacts: readonly Contact[]): string => contacts.map(cardOf).join('');

/** Enregistre un fichier `.vcf` sur l'appareil. */
export function downloadVcf(contacts: readonly Contact[], name: string): void {
  downloadText(`${name}.vcf`, toVcf(contacts), 'text/vcard;charset=utf-8');
}
