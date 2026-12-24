// Messages écrits par NewGate (code d'une redirection, D-105). Ils partent du compte de service,
// jamais de celui de l'utilisateur : il lirait le code dans ses propres messages, et la destination
// n'aurait rien confirmé.
import { z } from 'zod';
import { CAPABILITIES } from '../domain/calls.ts';
import { RedirectDestinationError, StalwartUnavailableError } from '../domain/errors.ts';
import type { JmapClient } from './jmap-client.ts';
import { ADDRESS_SERVICE_ID, type TokenIssuer } from './token-issuer.ts';

export interface ServiceMailer {
  /** RedirectDestinationError si l'adresse est refusée tout de suite. */
  send(message: { to: string; subject: string; text: string }): Promise<void>;
}

const USING = [CAPABILITIES.core, CAPABILITIES.mail, CAPABILITIES.submission];
const identityList = z.array(z.object({ id: z.string(), email: z.string() }));
const boxList = z.array(z.object({ id: z.string(), role: z.string().nullish() }));
const submissionList = z.array(
  z.object({
    deliveryStatus: z
      .record(
        z.string(),
        z.object({ delivered: z.string().optional(), smtpReply: z.string().optional() }),
      )
      .nullish(),
  }),
);

export function createServiceMailer(deps: {
  jmap: Pick<JmapClient, 'call' | 'session'>;
  tokens: Pick<TokenIssuer, 'signServiceMail'>;
}): ServiceMailer {
  return {
    async send({ to, subject, text }) {
      const token = await deps.tokens.signServiceMail();
      const accountId = (await deps.jmap.session(token)).primaryAccounts[CAPABILITIES.mail];
      if (accountId === undefined) throw new StalwartUnavailableError('compte de service absent');
      const call = async (calls: [string, Record<string, unknown>][]) => {
        const { methodResponses } = await deps.jmap.call(
          token,
          USING,
          calls.map(([method, args], index) => [method, { accountId, ...args }, String(index)]),
        );
        return calls.map(([method], index) => {
          const [name, body] = (methodResponses[index] ?? []) as [
            string?,
            Record<string, unknown>?,
          ];
          if (name !== method || body === undefined) {
            throw new StalwartUnavailableError('message de service : réponse JMAP inattendue');
          }
          return body;
        });
      };
      const [identities, boxes] = await call([
        ['Identity/get', { ids: null }],
        ['Mailbox/get', { ids: null, properties: ['id', 'role'] }],
      ]);
      const senders = identityList.safeParse(identities?.list).data ?? [];
      // `noreply@` du domaine principal, posée par deploy.sh ; à défaut, l'adresse technique.
      const from =
        senders.find(({ email }) => !email.startsWith(ADDRESS_SERVICE_ID)) ?? senders.at(0);
      const drafts = boxList.safeParse(boxes?.list).data?.find(({ role }) => role === 'drafts')?.id;
      if (from === undefined || drafts === undefined) {
        throw new StalwartUnavailableError('compte de service sans adresse');
      }
      const [email, submission] = await call([
        [
          'Email/set',
          {
            create: {
              m: {
                mailboxIds: { [drafts]: true },
                from: [{ name: 'NewGate', email: from.email }],
                to: [{ email: to }],
                subject,
                'header:Auto-Submitted:asText': 'auto-generated',
                bodyValues: { t: { value: text } },
                textBody: [{ partId: 't', type: 'text/plain' }],
              },
            },
          },
        ],
        [
          'EmailSubmission/set',
          {
            create: { s: { identityId: from.id, emailId: '#m' } },
            onSuccessDestroyEmail: ['#s'],
          },
        ],
      ]);
      const sent = (submission?.created as Record<string, { id?: string }> | undefined)?.s;
      if (sent !== undefined) {
        // Au-delà du plafond, la soumission est créée mais rien ne part (fait 21) : le dire.
        const [state] = await call([
          ['EmailSubmission/get', { ids: [sent.id], properties: ['deliveryStatus'] }],
        ]);
        const refused = submissionList
          .safeParse(state?.list)
          .data?.flatMap(({ deliveryStatus }) => Object.values(deliveryStatus ?? {}))
          .find(({ delivered }) => delivered === 'no');
        if (refused === undefined) return;
        // 5xx : adresse refusée ; 4xx : plafond atteint, à réessayer plus tard.
        if (/^\s*5\d\d\b/.test(refused.smtpReply ?? '')) throw new RedirectDestinationError();
        throw new StalwartUnavailableError('message de service refusé');
        return;
      }
      const draft = (email?.created as Record<string, { id?: string }> | undefined)?.m?.id;
      if (draft !== undefined) await call([['Email/set', { destroy: [draft] }]]);
      throw new StalwartUnavailableError('message de service non envoyé');
    },
  };
}
