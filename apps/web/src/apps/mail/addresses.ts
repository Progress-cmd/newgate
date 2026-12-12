// Destinataires saisis en texte : « Nom <adresse> », séparés par des virgules ou des points-virgules.
import type { MailAddress } from '../../lib/api.ts';

// Même règle que l'API (modules/email/src/domain/compose.ts).
const ATOM = String.raw`[^\s\p{C}@"<>(),:;\\\[\]]`;
const EMAIL = new RegExp(`^${ATOM}{1,64}@${ATOM}{1,255}$`, 'u');

/** Un destinataire : guillemets et chevrons protègent les séparateurs. */
const ENTRY = /(?:"(?:\\.|[^"\\])*"?|<[^>]*>?|[^,;\n"<])+/g;
const NAMED = /^(?:"((?:\\.|[^"\\])*)"|([^"<]*))\s*<([^<>]*)>$/;

export function parseAddresses(text: string): { valid: MailAddress[]; invalid: string[] } {
  const valid: MailAddress[] = [];
  const invalid: string[] = [];
  for (const raw of text.match(ENTRY) ?? []) {
    const entry = raw.trim();
    if (entry === '') continue;
    const named = NAMED.exec(entry);
    const email = (named?.[3] ?? entry).trim();
    if (!EMAIL.test(email)) {
      invalid.push(entry);
      continue;
    }
    const name = (named?.[1]?.replace(/\\(.)/g, '$1') ?? named?.[2] ?? '').trim();
    valid.push({ name: name === '' ? null : name, email });
  }
  return { valid, invalid };
}

export function formatAddresses(list: readonly MailAddress[]): string {
  return list
    .map(({ name, email }) => {
      if (name === null || name === '') return email;
      const shown = /[",;<>()@:\\[\]]/.test(name) ? `"${name.replace(/["\\]/g, '\\$&')}"` : name;
      return `${shown} <${email}>`;
    })
    .join(', ');
}
