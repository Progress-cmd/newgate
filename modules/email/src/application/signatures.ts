// Signature de chaque adresse (D-107), gardée par NewGate : `Identity/set` de Stalwart reste fermé.
import type { MailApi, MailContext } from '@newgate/module-mail';
import type { ModuleDatabase } from '@newgate/platform';
import { sql } from 'drizzle-orm';
import { ForbiddenSenderError, SignatureTooLongError } from '../domain/errors.ts';
import type { EmailApi } from './email.ts';

export const MAX_SIGNATURE_LINES = 10;
export const MAX_SIGNATURE_LENGTH = 5_000;
/** Avec les adresses des liens et les balises. */
const MAX_SIGNATURE_HTML = 50_000;

export interface Signature {
  email: string;
  /** Null : pas de signature. */
  html: string | null;
}

export interface SignaturesApi {
  /** Une entrée par adresse de la personne. */
  list(ctx: MailContext): Promise<Signature[]>;
  /** Remplace la signature d'une adresse ; un contenu vide la retire. */
  save(ctx: MailContext, input: { email: string; html: string }): Promise<Signature>;
}

export function createEmailSignatures(deps: {
  db: Pick<ModuleDatabase, 'withTenant'>;
  mail: Pick<MailApi, 'listIdentities'>;
  compose: EmailApi['compose'];
}): SignaturesApi {
  const { db, mail } = deps;
  return {
    async list(ctx) {
      const identities = await mail.listIdentities(ctx);
      const { rows } = await db.withTenant(ctx.tenantId, (tx) =>
        tx.execute<{ address: string; html: string }>(
          sql`select address, html from email.signatures where user_id = ${ctx.userId}`,
        ),
      );
      const known = new Map(rows.map(({ address, html }) => [address, html]));
      return identities.map(({ email }) => ({
        email,
        html: known.get(email.toLowerCase()) ?? null,
      }));
    },

    async save(ctx, input) {
      const address = input.email.toLowerCase();
      const own = (await mail.listIdentities(ctx)).find((i) => i.email.toLowerCase() === address);
      if (own === undefined) throw new ForbiddenSenderError();
      const { html, text } = await deps.compose(input.html);
      if (text.trim() === '') {
        await db.withTenant(ctx.tenantId, (tx) =>
          tx.execute(
            sql`delete from email.signatures where user_id = ${ctx.userId} and address = ${address}`,
          ),
        );
        return { email: own.email, html: null };
      }
      if (
        text.length > MAX_SIGNATURE_LENGTH ||
        html.length > MAX_SIGNATURE_HTML ||
        text.split('\n').length > MAX_SIGNATURE_LINES
      ) {
        throw new SignatureTooLongError();
      }
      await db.withTenant(ctx.tenantId, (tx) =>
        tx.execute(sql`
          insert into email.signatures (tenant_id, user_id, address, html)
          values (${ctx.tenantId}, ${ctx.userId}, ${address}, ${html})
          on conflict (tenant_id, user_id, address)
          do update set html = excluded.html, updated_at = now()`),
      );
      return { email: own.email, html };
    },
  };
}
