// Règles de redirection dans Stalwart (`x:MailRule`, faits 42 et 43), avec le jeton de l'utilisateur.
// Seul ce fichier en écrit : la garde JMAP publique du module ne connaît pas ces méthodes.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { CAPABILITIES } from '../domain/calls.ts';
import { refusedWrite, StalwartUnavailableError } from '../domain/errors.ts';
import { retryConflict, throwIfConflict } from './conflict.ts';
import type { JmapClient } from './jmap-client.ts';
import type { TokenIssuer } from './token-issuer.ts';

export interface RedirectRule {
  id: string;
  address: string;
  destination: string;
  keepCopy: boolean;
}

/** Nom de nos règles : celles d'un autre nom ne sont jamais touchées. */
const PREFIX = 'newgate-redirect:';
/** À changer avec la forme de la règle : les anciennes sont alors remplacées au passage suivant. */
const FORMAT = 1;
const USING = [CAPABILITIES.core, CAPABILITIES.mail, CAPABILITIES.stalwart];

const ruleList = z.array(z.object({ id: z.string(), name: z.string() }));
const boxList = z.array(z.object({ id: z.string(), role: z.string().nullish() }));

/** Le nom porte une empreinte du contenu : même nom, même règle. */
function nameOf(rule: RedirectRule, trash: string | undefined): string {
  const content = JSON.stringify([
    FORMAT,
    rule.address,
    rule.destination,
    rule.keepCopy ? null : trash,
  ]);
  return `${PREFIX}${rule.id}:${createHash('sha256').update(content).digest('hex').slice(0, 16)}`;
}

/**
 * Un message indésirable, ou qui usurpe l'expéditeur (`dmarc=fail`), reste ici. Sans copie, il va à la
 * corbeille : une destination qui refuse ne produit aucun avis (fait 43).
 */
export function mailRule(rule: RedirectRule, trash: string | undefined): Record<string, unknown> {
  if (!rule.keepCopy && trash === undefined) throw new StalwartUnavailableError('pas de corbeille');
  return {
    name: nameOf(rule, trash),
    isEnabled: true,
    conditions: {
      matchAll: {
        0: { '@type': 'RecipientAddress', operator: 'is', values: { [rule.address]: true } },
      },
      matchNone: {
        0: { '@type': 'SpamScore', percent: 50 },
        1: {
          '@type': 'Header',
          header: 'Authentication-Results',
          operator: 'contains',
          values: { 'dmarc=fail': true },
        },
      },
    },
    actions: {
      redirect: { addresses: { [rule.destination]: true }, keepCopy: true },
      ...(rule.keepCopy ? {} : { moveTo: { [trash ?? '']: true } }),
    },
  };
}

/** Amène les règles du compte à la liste voulue, et n'écrit rien si elles y sont déjà. */
async function applyRules(
  deps: { jmap: Pick<JmapClient, 'call'>; tokens: Pick<TokenIssuer, 'sign'> },
  account: { accountName: string; accountId: string },
  wanted: readonly RedirectRule[],
): Promise<void> {
  const { accountId } = account;
  const token = await deps.tokens.sign(account.accountName, ['mail']);
  const call = async (calls: [string, Record<string, unknown>][]) => {
    const { methodResponses } = await deps.jmap.call(
      token,
      USING,
      calls.map(([method, args], index) => [method, { accountId, ...args }, String(index)]),
    );
    return calls.map(([method], index) => {
      const [name, body] = (methodResponses[index] ?? []) as [string?, Record<string, unknown>?];
      if (name !== method || body === undefined) {
        throw new StalwartUnavailableError('règles : réponse JMAP inattendue');
      }
      return body;
    });
  };

  const [rules, boxes] = await call([
    ['x:MailRule/get', { ids: null }],
    ['Mailbox/get', { ids: null, properties: ['id', 'role'] }],
  ]);
  const present = ruleList.safeParse(rules?.list);
  const trash = boxList.safeParse(boxes?.list).data?.find(({ role }) => role === 'trash')?.id;
  // Sans corbeille, on doit encore pouvoir tout retirer (suspension).
  if (!present.success) {
    throw new StalwartUnavailableError('règles illisibles');
  }
  const missing = new Map(wanted.map((rule) => [nameOf(rule, trash), rule]));
  const destroy: string[] = [];
  for (const { id, name } of present.data) {
    if (!name.startsWith(PREFIX)) continue;
    // Déjà là : à garder une fois ; un doublon (réponse perdue) est retiré.
    if (!missing.delete(name)) destroy.push(id);
  }
  if (missing.size === 0 && destroy.length === 0) return;
  const create = Object.fromEntries(
    [...missing.values()].map((rule, index) => [`r${String(index)}`, mailRule(rule, trash)]),
  );
  const [answer] = await call([['x:MailRule/set', { create, destroy }]]);
  throwIfConflict(answer?.notCreated, answer?.notDestroyed);
  const created = Object.keys(answer?.created ?? {}).length;
  const destroyed = ((answer?.destroyed ?? []) as unknown[]).length;
  if (created !== missing.size || destroyed !== destroy.length) {
    throw new StalwartUnavailableError('règles de redirection refusées');
  }
}
export const applyRedirectRules = (...args: Parameters<typeof applyRules>): Promise<void> =>
  retryConflict(() => applyRules(...args));

/**
 * Avis écrit par NewGate dans la boîte de réception : posé, pas envoyé. Il ne dépend donc ni du plafond
 * d'envoi ni d'une file, et aucune redirection ne l'emporte.
 */
export async function fileNotice(
  deps: { jmap: Pick<JmapClient, 'call'>; tokens: Pick<TokenIssuer, 'sign'> },
  account: { accountName: string; accountId: string },
  notice: { subject: string; text: string },
): Promise<void> {
  const { accountId, accountName } = account;
  const token = await deps.tokens.sign(accountName, ['mail']);
  const using = [CAPABILITIES.core, CAPABILITIES.mail];
  const boxes = await deps.jmap.call(token, using, [
    ['Mailbox/get', { accountId, ids: null, properties: ['id', 'role'] }, 'b'],
  ]);
  const listed = boxes.methodResponses[0] as [string, { list?: unknown }] | undefined;
  const inbox = boxList.safeParse(listed?.[1].list).data?.find(({ role }) => role === 'inbox')?.id;
  if (inbox === undefined) throw new StalwartUnavailableError('boîte de réception illisible');
  const answer = await deps.jmap.call(token, using, [
    [
      'Email/set',
      {
        accountId,
        create: {
          m: {
            mailboxIds: { [inbox]: true },
            from: [{ name: 'NewGate', email: accountName }],
            to: [{ email: accountName }],
            subject: notice.subject,
            bodyValues: { t: { value: notice.text } },
            textBody: [{ partId: 't', type: 'text/plain' }],
          },
        },
      },
      's',
    ],
  ]);
  const set = answer.methodResponses[0] as
    | [string, { created?: { m?: unknown } | null; notCreated?: { m?: { type?: string } } | null }]
    | undefined;
  if (set?.[1].created?.m === undefined) {
    throw refusedWrite(set?.[1].notCreated?.m?.type, 'avis non écrit');
  }
}
