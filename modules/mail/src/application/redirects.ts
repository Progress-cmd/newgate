// Redirections (D-105) : la destination confirme par un code avant qu'une règle n'existe dans
// Stalwart. Sens sûr en cas de panne : on arrête d'abord dans Stalwart, puis en base ; on active
// d'abord en base, et la règle manquante se pose au passage suivant.
import { type ModuleDatabase, newId, type TenantId } from '@newgate/platform';
import {
  AddressesClosedError,
  AddressRedirectedError,
  NotFoundError,
  RedirectCodeError,
  StalwartResponseTooLargeError,
  MailboxFullError,
  StalwartUnavailableError,
} from '../domain/errors.ts';
import { CODE_TTL_MINUTES, redirectDestination } from '../domain/redirect.ts';
import { createPerAccount } from '../infra/per-account.ts';
import { codeMatches, hashCode, newCode } from '../infra/redirect-code.ts';
import type { RedirectRule } from '../infra/redirect-rules.ts';
import * as table from '../infra/redirects.ts';
import type { ServiceMailer } from '../infra/service-mailer.ts';

export interface MailRedirect {
  id: string;
  destination: string;
  /** Faux : ce qui est redirigé est classé à la corbeille. */
  keepCopy: boolean;
  /** `pending` : rien n'est redirigé, la destination n'a pas encore confirmé. */
  state: 'pending' | 'active';
}

export interface RedirectRequest {
  address: string;
  destination: string;
  keepCopy: boolean;
}

/** Refuse, en rejetant, l'envoi d'un code vers cette destination. */
export type AllowCode = (destination: string) => Promise<void>;

interface Owner {
  tenantId: TenantId;
  userId: string;
}

const shown = ({ id, destination, keepCopy, state }: table.RedirectRow): MailRedirect => ({
  id,
  destination,
  keepCopy,
  state,
});
const active = (rows: readonly table.RedirectRow[]) => rows.filter((r) => r.state === 'active');

function codeMessage(address: string, code: string) {
  const minutes = String(CODE_TTL_MINUTES);
  return {
    subject: 'NewGate : confirmer une redirection / confirm a forwarding',
    text: [
      `${address} demande à faire suivre son courrier vers cette adresse.`,
      `Pour accepter, donnez ce code à la personne qui vous l'a demandé : ${code}`,
      `Il vaut ${minutes} minutes. Si vous n'attendiez pas ce message, ignorez-le : rien ne sera redirigé.`,
      '',
      '--',
      '',
      `${address} asks to forward its mail to this address.`,
      `To accept, give this code to the person who asked you: ${code}`,
      `It is valid for ${minutes} minutes. If you did not expect this message, ignore it: nothing will be forwarded.`,
      '',
    ].join('\n'),
  };
}

const startedNotice = ({ address, destination }: table.RedirectRow) => ({
  subject: `NewGate : ${address} est redirigée / is forwarded`,
  text: [
    `Le courrier de ${address} est maintenant redirigé vers ${destination}.`,
    `Si vous ne l'avez pas demandé, arrêtez la redirection dans Mail et changez votre mot de passe.`,
    '',
    '--',
    '',
    `Mail for ${address} is now forwarded to ${destination}.`,
    `If you did not ask for this, stop the forwarding in Mail and change your password.`,
    '',
  ].join('\n'),
});

export function createRedirects(deps: {
  db: ModuleDatabase;
  mailer: ServiceMailer;
  /** Amène les règles de Stalwart à la liste donnée. */
  apply(owner: Owner, rules: readonly RedirectRule[]): Promise<void>;
  inPlace(owner: Owner): Promise<string[]>;
  /** Écrit un avis dans la boîte de la personne. */
  notify(owner: Owner, notice: { subject: string; text: string }): Promise<void>;
  accountDomain: string;
  openTo: readonly string[];
}) {
  const { db, mailer } = deps;
  const open = new Set(deps.openTo.map((id) => id.toLowerCase()));
  // Les règles d'un compte se lisent puis s'écrivent : une opération à la fois par personne.
  const queue = createPerAccount(1);
  const rowsOf = ({ tenantId, userId }: Owner) =>
    db.withTenant(tenantId, (tx) => table.listRedirects(tx, userId));

  /**
   * Met Stalwart en accord avec la base, même sans redirection : une règle sans ligne (restauration,
   * panne) redirigerait sans que personne ne la voie. Écrit aussi l'avis qui manque.
   */
  async function reconcile(owner: Owner): Promise<void> {
    const rows = active(await rowsOf(owner));
    await deps.apply(owner, rows);
    for (const row of rows.filter(({ notified }) => !notified)) {
      try {
        await deps.notify(owner, startedNotice(row));
      } catch (error) {
        // Boîte pleine (D-120) : la redirection vaut quand même, l'avis s'écrira au passage suivant.
        if (error instanceof MailboxFullError) return;
        throw error;
      }
      await db.withTenant(owner.tenantId, (tx) => table.markNotified(tx, owner.userId, row.id));
    }
  }
  const unavailable = (error: unknown) =>
    error instanceof StalwartUnavailableError || error instanceof StalwartResponseTooLargeError;

  return {
    /** Redirections par adresse ; remet au passage Stalwart en accord avec elles. */
    async list(owner: Owner): Promise<Map<string, MailRedirect>> {
      const rows = await queue.run(owner.userId, async () => {
        try {
          await reconcile(owner);
        } catch (error) {
          // La liste reste lisible ; la reprise se fera au passage suivant.
          if (!unavailable(error)) throw error;
        }
        return rowsOf(owner);
      });
      return new Map(rows.map((row) => [row.address, shown(row)]));
    },

    /** `allowCode` peut refuser (limite de débit) : appelé seulement quand un code va partir. */
    async request(
      owner: Owner,
      asked: RedirectRequest,
      allowCode: AllowCode = () => Promise.resolve(),
    ): Promise<MailRedirect> {
      if (!open.has(owner.tenantId.toLowerCase())) throw new AddressesClosedError();
      const own = await deps.inPlace(owner);
      const address = asked.address.trim().toLowerCase();
      if (!own.includes(address)) throw new NotFoundError();
      const destination = redirectDestination(asked.destination, own, deps.accountDomain);
      const { keepCopy } = asked;
      return queue.run(owner.userId, async () => {
        const rows = await rowsOf(owner);
        const current = rows.find((row) => row.address === address);
        if (current?.state === 'active') {
          if (current.destination === destination) {
            await db.withTenant(owner.tenantId, (tx) =>
              table.setKeepCopy(tx, owner.userId, current.id, keepCopy),
            );
            await reconcile(owner);
            return shown({ ...current, keepCopy });
          }
        }
        await allowCode(destination);
        // Autre destination : rien ne part plus tant qu'elle n'a pas confirmé.
        await deps.apply(
          owner,
          active(rows).filter((row) => row !== current),
        );
        const id = newId();
        const code = newCode();
        await db.withTenant(owner.tenantId, (tx) =>
          table.requestRedirect(tx, {
            ...owner,
            id,
            address,
            destination,
            keepCopy,
            codeHash: hashCode(id, code),
          }),
        );
        try {
          await mailer.send({ to: destination, ...codeMessage(address, code) });
        } catch (error) {
          // Pas de demande en attente d'un code qui n'est jamais parti.
          await db.withTenant(owner.tenantId, (tx) => table.deleteRedirect(tx, owner.userId, id));
          throw error;
        }
        return { id, destination, keepCopy, state: 'pending' };
      });
    },

    async confirm(owner: Owner, id: string, code: string): Promise<MailRedirect> {
      const own = await deps.inPlace(owner);
      return queue.run(owner.userId, async () => {
        const row = (await rowsOf(owner)).find((candidate) => candidate.id === id);
        if (row === undefined || !own.includes(row.address)) throw new NotFoundError();
        if (row.state === 'pending') {
          // L'essai est compté dans sa propre transaction : un refus ne l'annule pas.
          const hash = await db.withTenant(owner.tenantId, (tx) =>
            table.takeAttempt(tx, owner.userId, id),
          );
          if (hash === null || !codeMatches(id, code, hash)) throw new RedirectCodeError();
          await db.withTenant(owner.tenantId, (tx) => table.activateRedirect(tx, owner.userId, id));
        }
        await reconcile(owner);
        return shown({ ...row, state: 'active' });
      });
    },

    async stop(owner: Owner, id: string): Promise<void> {
      await queue.run(owner.userId, async () => {
        const rows = await rowsOf(owner);
        const row = rows.find((candidate) => candidate.id === id);
        if (row === undefined) throw new NotFoundError();
        await deps.apply(
          owner,
          active(rows).filter((other) => other !== row),
        );
        await db.withTenant(owner.tenantId, (tx) => table.deleteRedirect(tx, owner.userId, id));
      });
    },

    /** Avant le retrait d'une adresse : refus si elle est redirigée, oubli d'une demande en attente. */
    async beforeRetire(owner: Owner, address: string): Promise<void> {
      // Dans la même file : une confirmation en cours ne passe pas entre la lecture et l'oubli.
      await queue.run(owner.userId, async () => {
        const row = (await rowsOf(owner)).find((candidate) => candidate.address === address);
        if (row === undefined) return;
        if (row.state === 'active') throw new AddressRedirectedError();
        await db.withTenant(owner.tenantId, (tx) => table.deleteRedirect(tx, owner.userId, row.id));
      });
    },

    /** Règles voulues, sans contrôle du compte : suspension et reprise. */
    activeRules: async (owner: Owner): Promise<RedirectRule[]> => active(await rowsOf(owner)),
  };
}
