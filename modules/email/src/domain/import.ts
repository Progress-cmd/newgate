// Import d'anciennes boîtes (D-106) : format d'un lot, marque des messages importés, identifiant
// d'un message. Le fichier `.mbox` est lu par le navigateur ; ici n'arrivent que des messages bruts.
import { z } from 'zod';
import { messageId as jmapId } from './compose.ts';
import { InvalidBatchError } from './errors.ts';

export const IMPORT_STATES = ['running', 'done', 'cancelling', 'cancelled'] as const;
export type ImportState = (typeof IMPORT_STATES)[number];

/** `existing` : déjà dans la boîte (renvoi automatique, autre import) ; `refused` : illisible. */
export const IMPORT_OUTCOMES = ['imported', 'existing', 'refused'] as const;
export type ImportOutcome = (typeof IMPORT_OUTCOMES)[number];

/** Messages par lot, et taille d'un lot de petits messages. Un gros message fait un lot à lui seul. */
export const MAX_BATCH_MESSAGES = 200;
export const MAX_BATCH_BYTES = 16 * 2 ** 20;
const MAX_BATCH_HEADER_BYTES = 2 ** 20;
/** Dossiers d'un message, au plus : la limite de Stalwart. */
const MAX_MAILBOXES = 100;
/** Au-delà, Stalwart refuserait l'envoi entier (`maxSizeUpload`, 50 Mo, marque comprise). */
export const MAX_IMPORT_MESSAGE_BYTES = 49_000_000;

const item = z
  .object({
    size: z.number().int().min(1).max(MAX_IMPORT_MESSAGE_BYTES),
    /** Date de réception, à la seconde. */
    receivedAt: z.iso
      .datetime({ offset: true })
      .transform((date) => new Date(date))
      .refine((date) => date.getTime() >= 0 && date.getUTCFullYear() < 2100)
      .transform((date) => jmapDate(date)),
    mailboxIds: z.array(jmapId).min(1).max(MAX_MAILBOXES),
    seen: z.boolean().default(false),
    flagged: z.boolean().default(false),
    answered: z.boolean().default(false),
    draft: z.boolean().default(false),
  })
  .strict();
const batchHeader = z
  .object({ messages: z.array(item).min(1).max(MAX_BATCH_MESSAGES) })
  .strict()
  .refine(
    ({ messages }) =>
      messages.length === 1 || messages.reduce((sum, m) => sum + m.size, 0) <= MAX_BATCH_BYTES,
  );

export type BatchItem = z.infer<typeof item>;

/** Date au format de JMAP, à la seconde. */
export const jmapDate = (date: Date): string => `${date.toISOString().slice(0, 19)}Z`;

/** Lit exactement le nombre d'octets demandé dans un flux. */
export function createByteReader(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  let rest: Uint8Array = new Uint8Array();
  const pull = async (): Promise<boolean> => {
    const { done, value } = await reader.read();
    if (done) return false;
    rest = value;
    return true;
  };
  return {
    async read(size: number): Promise<Uint8Array> {
      const out = new Uint8Array(size);
      let filled = 0;
      while (filled < size) {
        if (rest.byteLength === 0 && !(await pull())) throw new InvalidBatchError();
        const part = rest.subarray(0, size - filled);
        out.set(part, filled);
        filled += part.byteLength;
        rest = rest.subarray(part.byteLength);
      }
      return out;
    },
    /** Rien ne doit suivre le dernier message annoncé. */
    async end(): Promise<void> {
      while (rest.byteLength === 0) if (!(await pull())) return;
      throw new InvalidBatchError();
    },
    cancel: () => reader.cancel().catch(() => undefined),
  };
}
export type ByteReader = ReturnType<typeof createByteReader>;

/**
 * En-tête d'un lot : sa longueur sur quatre octets (gros-boutiste), puis du JSON. Les messages
 * suivent, bout à bout. Aucun nom de dossier ni d'expéditeur ne passe donc par une URL.
 */
export async function readBatchHeader(reader: ByteReader): Promise<BatchItem[]> {
  const prefix = await reader.read(4);
  const length = new DataView(prefix.buffer).getUint32(0);
  if (length > MAX_BATCH_HEADER_BYTES) throw new InvalidBatchError();
  const text = new TextDecoder().decode(await reader.read(length));
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new InvalidBatchError();
  }
  const parsed = batchHeader.safeParse(json);
  if (!parsed.success) throw new InvalidBatchError();
  return parsed.data.messages;
}

/** En-têtes lus au plus pour y chercher l'identifiant. */
const MAX_HEADERS = 256 * 1024;

/** `Message-ID` d'un message brut, sans chevrons ; null s'il n'en a pas. */
export function messageIdOf(raw: Uint8Array): string | null {
  const text = Buffer.from(raw.buffer, raw.byteOffset, Math.min(raw.byteLength, MAX_HEADERS));
  const headers = text.toString('latin1').split(/\r?\n\r?\n/, 1)[0] ?? '';
  return /^message-id:\s*<([^<>\s]{1,998})>/im.exec(headers)?.[1] ?? null;
}
