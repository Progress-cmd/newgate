// Fichiers .mbox fabriqués pour les tests.

export interface FixtureMessage {
  subject?: string;
  /** Valeur de X-Gmail-Labels. */
  labels?: string;
  headers?: string;
  body?: string;
}

const encoded = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  return /^[\x20-\x7e]*$/.test(text)
    ? text
    : `=?UTF-8?Q?${Array.from(bytes, (b) => `=${b.toString(16).toUpperCase().padStart(2, '0')}`).join('')}?=`;
};

export function mboxFile(name: string, messages: readonly FixtureMessage[]): File {
  const text = messages.map(({ subject, labels, headers, body }, i) =>
    [
      'From 1@xxx Thu Dec 24 09:00:00 +0000 2020',
      ...(labels === undefined ? [] : [`X-Gmail-Labels: ${encoded(labels)}`]),
      ...(headers === undefined ? [] : [headers]),
      `Message-ID: <${String(i)}@example.org>`,
      `Subject: ${subject ?? `Message ${String(i)}`}`,
      '',
      body ?? `Texte ${String(i)}`,
      '',
      '',
    ].join('\n'),
  );
  return new File(text, name);
}
