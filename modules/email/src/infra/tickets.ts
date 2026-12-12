// Tickets de l'origine de contenu (D-77) : ni cookie ni jeton là-bas, l'URL porte un droit court,
// lié à l'utilisateur, au message et à la partie. Chiffrés (AES-256-GCM) : rien à stocker, et l'URL
// ne montre ni l'utilisateur ni le message. La clé vit avec le processus (une instance, D-51) : un
// redémarrage périme les tickets, l'interface en redemande.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { parseTenantId, type TenantId } from '@newgate/platform';
import { z } from 'zod';

export const TICKET_TTL_SECONDS = 300;
/** Longueur maximale d'un ticket dans une URL. */
export const MAX_TICKET_LENGTH = 1024;

export type ContentGrant = { tenantId: TenantId; userId: string; messageId: string } & (
  { kind: 'html'; images: boolean } | { kind: 'attachment'; blobId: string; inline: boolean }
);

export interface TicketBox {
  seal(grant: ContentGrant): string;
  /** Droit du ticket, ou null s'il est expiré, altéré ou d'une autre clé. */
  open(ticket: string): ContentGrant | null;
}

const common = {
  tenantId: z.uuid().transform((value) => parseTenantId(value)),
  userId: z.uuid(),
  messageId: z.string(),
};
const payload = z.object({
  expiresAt: z.number(),
  grant: z.discriminatedUnion('kind', [
    z.object({ ...common, kind: z.literal('html'), images: z.boolean() }),
    z.object({
      ...common,
      kind: z.literal('attachment'),
      blobId: z.string(),
      inline: z.boolean(),
    }),
  ]),
});

const IV_BYTES = 12;
const TAG_BYTES = 16;

export function createTicketBox(opts: { now?: () => number } = {}): TicketBox {
  const key = randomBytes(32);
  const now = opts.now ?? Date.now;
  return {
    seal(grant) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const clear = JSON.stringify({ expiresAt: now() + TICKET_TTL_SECONDS * 1000, grant });
      const sealed = Buffer.concat([cipher.update(clear, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64url');
    },
    open(ticket) {
      if (ticket.length > MAX_TICKET_LENGTH || !/^[A-Za-z0-9_-]+$/.test(ticket)) return null;
      const bytes = Buffer.from(ticket, 'base64url');
      if (bytes.length <= IV_BYTES + TAG_BYTES) return null;
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, IV_BYTES), {
          authTagLength: TAG_BYTES,
        });
        decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
        const clear = Buffer.concat([
          decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)),
          decipher.final(),
        ]);
        const { expiresAt, grant } = payload.parse(JSON.parse(clear.toString('utf8')));
        return now() < expiresAt ? grant : null;
      } catch {
        return null;
      }
    },
  };
}
