// Adresses créées dans l'appli (D-105). La base dit ce qui est voulu, Stalwart ce qui est en place ;
// `sync` amène le second au premier. Une panne entre les deux se répare donc au passage suivant.
import { type ModuleDatabase, newId, type TenantId } from '@newgate/platform';
import { newAddress } from '../domain/address.ts';
import {
  AddressesClosedError,
  AddressLimitError,
  AddressUnavailableError,
  LastAddressError,
  NotFoundError,
  StalwartResponseTooLargeError,
  StalwartUnavailableError,
} from '../domain/errors.ts';
import type { AddressDirectory } from '../infra/address-directory.ts';
import * as table from '../infra/addresses.ts';
import { createPerAccount } from '../infra/per-account.ts';

export interface MailAddress {
  /** `null` pour une adresse d'`instance.yaml` : l'utilisateur ne peut pas la retirer. */
  id: string | null;
  address: string;
  /** `pending` : réservée, en cours de pose ; `retired` : ne reçoit plus, reste à l'utilisateur. */
  state: table.AddressRow['state'];
}

export interface MailAddresses {
  /** Adresse d'expédition par défaut d'abord. */
  items: MailAddress[];
  /** Domaines où l'utilisateur peut créer une adresse ; vide si la création est fermée. */
  domains: string[];
}

/** Adresses gardées par personne, retirées comprises, pour chaque adresse permise. */
const KEPT_PER_ALLOWED = 3;

interface Owner {
  tenantId: TenantId;
  userId: string;
}

export function createAddresses(deps: {
  db: ModuleDatabase;
  directory: AddressDirectory;
  /** Adresses en place, vues par l'utilisateur (`Identity/get`), la principale d'abord. */
  inPlace(owner: Owner): Promise<string[]>;
  domains: readonly string[];
  openTo: readonly string[];
  /** Adresses d'`instance.yaml`, posées ou non. */
  managed: readonly string[];
}) {
  const { db, directory, domains } = deps;
  const open = new Set(deps.openTo.map((id) => id.toLowerCase()));
  const managed = new Set(deps.managed.map((address) => address.toLowerCase()));
  // Lecture puis écriture de la liste entière dans Stalwart : une à la fois par personne.
  const queue = createPerAccount(1);
  const known = (row: table.AddressRow) =>
    !managed.has(row.address) && domains.includes(row.address.slice(row.address.indexOf('@') + 1));
  const rowsOf = ({ tenantId, userId }: Owner) =>
    db.withTenant(tenantId, (tx) => table.listAddresses(tx, userId));

  /** Rend les adresses réservées que Stalwart refuse (tenues par un autre compte) : elles sont libérées. */
  async function sync(owner: Owner): Promise<ReadonlySet<string>> {
    const refused = new Set<string>();
    const rows = (await rowsOf(owner)).filter(known);
    if (rows.length === 0) return refused;
    const active = rows.filter((row) => row.state === 'active').map((row) => row.address);
    const pending = rows.filter((row) => row.state === 'pending');
    const place = (addresses: readonly string[]) =>
      directory.change(owner.userId, domains, (current) => [
        ...current.filter((address) => !rows.some((row) => row.address === address)),
        ...active,
        ...addresses,
      ]);
    try {
      await place(pending.map((row) => row.address));
    } catch (error) {
      if (!(error instanceof AddressUnavailableError) || pending.length === 0) throw error;
      // Une par une : une adresse refusée ne doit pas empêcher les autres.
      const accepted: string[] = [];
      for (const { address } of pending) {
        try {
          await place([...accepted, address]);
          accepted.push(address);
        } catch (reason) {
          if (!(reason instanceof AddressUnavailableError)) throw reason;
          refused.add(address);
        }
      }
      // Un refus n'écrit rien : poser ce qui est accepté, retraits compris.
      await place(accepted);
    }
    await db.withTenant(owner.tenantId, async (tx) => {
      for (const { id, address } of pending) {
        if (refused.has(address)) await table.deletePending(tx, id);
        else await table.activatePending(tx, id);
      }
    });
    return refused;
  }

  const unavailable = (error: unknown) =>
    error instanceof StalwartUnavailableError || error instanceof StalwartResponseTooLargeError;

  return {
    async list(owner: Owner): Promise<MailAddresses> {
      let rows = await rowsOf(owner);
      let placed = await deps.inPlace(owner);
      const late = rows
        .filter(known)
        .some(
          (row) =>
            row.state === 'pending' || placed.includes(row.address) === (row.state === 'retired'),
        );
      if (late) {
        try {
          await queue.run(owner.userId, () => sync(owner));
          rows = await rowsOf(owner);
          placed = await deps.inPlace(owner);
        } catch (error) {
          // La liste reste lisible ; la reprise se fera au passage suivant.
          if (!unavailable(error) && !(error instanceof AddressUnavailableError)) throw error;
        }
      }
      const own = rows.filter((row) => !managed.has(row.address));
      const byAddress = new Map(own.map((row) => [row.address, row]));
      return {
        items: [
          ...placed.map((address): MailAddress => {
            const row = byAddress.get(address);
            return { id: row?.id ?? null, address, state: row?.state ?? 'active' };
          }),
          ...own
            .filter((row) => !placed.includes(row.address))
            .map(({ id, address, state }): MailAddress => ({
              id,
              address,
              state: state === 'active' ? 'pending' : state,
            })),
        ],
        domains: open.has(owner.tenantId.toLowerCase()) ? [...domains] : [],
      };
    },

    /** Crée une adresse, ou reprend une adresse que l'utilisateur avait retirée. */
    async create(owner: Owner, raw: string, max: number): Promise<MailAddress> {
      if (!open.has(owner.tenantId.toLowerCase())) throw new AddressesClosedError();
      const { address, reserved } = newAddress(raw, domains);
      return queue.run(owner.userId, async () => {
        const row = await db.withTenant(owner.tenantId, async (tx) => {
          await table.lockAccount(tx, owner.userId);
          const rows = await table.listAddresses(tx, owner.userId);
          const mine = rows.find((candidate) => candidate.address === address);
          if (mine !== undefined && mine.state !== 'retired') return mine;
          // Avant tout refus : à la limite, la réponse ne dit rien de l'adresse demandée.
          if (rows.filter(({ state }) => state !== 'retired').length >= max) {
            throw new AddressLimitError();
          }
          if (reserved || managed.has(address)) throw new AddressUnavailableError();
          if (mine !== undefined) {
            await table.setAddressState(tx, mine.id, 'pending');
            return mine;
          }
          if (rows.length >= max * KEPT_PER_ALLOWED) throw new AddressLimitError();
          const id = newId();
          if (!(await table.insertAddress(tx, { ...owner, id, address }))) {
            throw new AddressUnavailableError();
          }
          return { id };
        });
        if ((await sync(owner)).has(address)) throw new AddressUnavailableError();
        return { id: row.id, address, state: 'active' };
      });
    },

    /** Retire une adresse : elle cesse de recevoir, et reste réservée à l'utilisateur. */
    async retire(
      owner: Owner,
      id: string,
      /** Contrôle avant tout retrait (redirection active). */
      before: (address: string) => Promise<void> = () => Promise.resolve(),
    ): Promise<void> {
      await queue.run(owner.userId, async () => {
        const row = (await rowsOf(owner)).find((candidate) => candidate.id === id);
        if (row === undefined || managed.has(row.address)) throw new NotFoundError();
        if (row.state !== 'retired') {
          await before(row.address);
          const placed = await deps.inPlace(owner);
          if (placed.length === 1 && placed[0] === row.address) throw new LastAddressError();
          await db.withTenant(owner.tenantId, (tx) => table.setAddressState(tx, row.id, 'retired'));
        }
        await sync(owner);
      });
    },
  };
}
