// Export de contacts en vCard 3.0, le format que Google, Outlook, Android et iOS importent tous. Il porte ce que la
// fiche montre ; la photo et les champs que NewGate n'affiche pas n'y sont pas.
import type { Contact } from '../../lib/api.ts';

const EMAIL = { home: 'INTERNET,HOME', work: 'INTERNET,WORK', other: 'INTERNET' } as const;
const PHONE = { mobile: 'CELL', home: 'HOME', work: 'WORK', fax: 'FAX', other: 'VOICE' } as const;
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

function cardOf({ name, emails, phones, address, organization, note }: Contact): string {
  return [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `N:${escape(name.family ?? '')};${escape(name.given ?? (name.family === undefined ? name.full : ''))};;;`,
    `FN:${escape(name.full)}`,
    ...emails.map((e) => `EMAIL;TYPE=${EMAIL[e.type]}:${escape(e.value)}`),
    ...phones.map((p) => `TEL;TYPE=${PHONE[p.type]}:${escape(p.value)}`),
    ...(address === undefined
      ? []
      : [
          `ADR:;;${[
            address.street,
            address.locality,
            address.region,
            address.postcode,
            address.country,
          ]
            .map((part) => escape(part ?? ''))
            .join(';')}`,
        ]),
    ...(organization === undefined ? [] : [`ORG:${escape(organization)}`]),
    ...(note === undefined ? [] : [`NOTE:${escape(note)}`]),
    'END:VCARD',
  ]
    .map(fold)
    .join('');
}

export const toVcf = (contacts: readonly Contact[]): string => contacts.map(cardOf).join('');

/** Enregistre un fichier `.vcf` sur l'appareil. */
export function downloadVcf(contacts: readonly Contact[], name: string): void {
  const url = URL.createObjectURL(
    new Blob([toVcf(contacts)], { type: 'text/vcard;charset=utf-8' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = `${name}.vcf`;
  link.click();
  // Certains navigateurs lisent l'adresse après le clic.
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 10_000);
}
