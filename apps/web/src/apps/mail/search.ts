// Ce que l'on rédige, dans l'URL : un brouillon, une réponse, un transfert, ou rien (nouveau message).
export interface ComposeSearch {
  draft?: string;
  reply?: string;
  /** Réponse à tous. */
  all?: true;
  forward?: string;
}

const messageId = (value: unknown): string | null =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : null;

export function composeSearch(raw: Record<string, unknown>): ComposeSearch {
  const draft = messageId(raw.draft);
  if (draft !== null) return { draft };
  const reply = messageId(raw.reply);
  if (reply !== null) return raw.all === true ? { reply, all: true } : { reply };
  const forward = messageId(raw.forward);
  return forward === null ? {} : { forward };
}
