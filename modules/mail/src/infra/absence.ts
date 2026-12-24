// Réponse d'absence dans Stalwart (`VacationResponse`, faits 52, 56 et 57), avec le jeton de l'utilisateur.
// Seul ce fichier l'écrit : la garde JMAP publique du module ne connaît pas ces méthodes.
import { type StoredAbsence, storedAbsence } from '../domain/absence.ts';
import { CAPABILITIES } from '../domain/calls.ts';
import { StalwartUnavailableError } from '../domain/errors.ts';
import { decodeSubject, encodeSubject } from '../domain/encoded-subject.ts';
import { retryConflict, throwIfConflict } from './conflict.ts';
import type { JmapClient } from './jmap-client.ts';
import type { TokenIssuer } from './token-issuer.ts';

const USING = [CAPABILITIES.core, 'urn:ietf:params:jmap:vacationresponse'];

interface Deps {
  jmap: Pick<JmapClient, 'call'>;
  tokens: Pick<TokenIssuer, 'sign'>;
}
interface Account {
  accountName: string;
  accountId: string;
}

async function call(
  { jmap, tokens }: Deps,
  { accountName, accountId }: Account,
  method: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const token = await tokens.sign(accountName, ['mail']);
  const { methodResponses } = await jmap.call(token, USING, [
    [method, { accountId, ...args }, 'v'],
  ]);
  const [name, body] = (methodResponses[0] ?? []) as [string?, Record<string, unknown>?];
  if (name !== method || body === undefined) {
    throw new StalwartUnavailableError('absence : réponse JMAP inattendue');
  }
  return body;
}

export async function readAbsence(deps: Deps, account: Account): Promise<StoredAbsence> {
  const { list } = await call(deps, account, 'VacationResponse/get', { ids: ['singleton'] });
  const read = storedAbsence.array().length(1).safeParse(list);
  const [stored] = read.data ?? [];
  if (stored === undefined) throw new StalwartUnavailableError('absence illisible');
  return { ...stored, subject: stored.subject == null ? null : decodeSubject(stored.subject) };
}

async function update(deps: Deps, account: Account, changes: Record<string, unknown>) {
  const { updated, notUpdated } = await call(deps, account, 'VacationResponse/set', {
    update: { singleton: changes },
  });
  throwIfConflict(notUpdated);
  if (updated == null || typeof updated !== 'object' || !('singleton' in updated)) {
    throw new StalwartUnavailableError('absence refusée');
  }
}

const instant = (date: Date | null) => date?.toISOString().replace(/\.\d+Z$/, 'Z') ?? null;
const sameInstant = (a: string | null | undefined, b: string | null) =>
  (a == null ? null : Date.parse(a)) === (b === null ? null : Date.parse(b));

/** Rien n'est écrit si rien ne change : réenregistrée, une absence répond de nouveau à tous (fait 52). */
async function write(
  deps: Deps,
  account: Account,
  wanted: { from: Date; to: Date | null; subject: string; text: string },
): Promise<void> {
  const [fromDate, toDate] = [instant(wanted.from), instant(wanted.to)];
  const current = await readAbsence(deps, account);
  if (
    current.isEnabled &&
    sameInstant(current.fromDate, fromDate) &&
    sameInstant(current.toDate, toDate) &&
    current.subject === wanted.subject &&
    current.textBody === wanted.text
  ) {
    return;
  }
  await update(deps, account, {
    isEnabled: true,
    fromDate,
    toDate,
    subject: encodeSubject(wanted.subject),
    textBody: wanted.text,
    htmlBody: null,
  });
}

export const writeAbsence = (...args: Parameters<typeof write>): Promise<void> =>
  retryConflict(() => write(...args));

/** Arrête la réponse et garde son texte pour la prochaine fois. */
export const stopAbsence = (deps: Deps, account: Account): Promise<void> =>
  retryConflict(async () => {
    const { isEnabled } = await readAbsence(deps, account);
    if (isEnabled) await update(deps, account, { isEnabled: false });
  });
