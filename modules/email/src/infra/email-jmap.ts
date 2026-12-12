// Appels JMAP Mail, toujours par le module mail (jeton dérivé de portée `mail`, compte de
// l'utilisateur posé par mail). Rien ici ne choisit un compte.
import {
  CAPABILITIES,
  type JmapCallOptions,
  type MailApi,
  type MailContext,
  StalwartUnavailableError,
} from '@newgate/module-mail';

const USING = [CAPABILITIES.core, CAPABILITIES.mail, CAPABILITIES.submission];

export type Args = Record<string, unknown>;
export interface SetError {
  type: string;
}

export interface EmailGateway {
  /** Envoie un lot d'appels ; chaque réponse se lit par l'identifiant de son appel. */
  call(
    ctx: MailContext,
    calls: readonly (readonly [method: string, args: Args, id: string])[],
    opts?: JmapCallOptions,
  ): Promise<(id: string) => Args & { error?: string }>;
}

export function createEmailGateway(mail: Pick<MailApi, 'jmap'>): EmailGateway {
  return {
    async call(ctx, calls, opts) {
      const { methodResponses } = await mail.jmap(ctx, 'mail', USING, calls, opts);
      const responses = methodResponses as [string, Args, string][];
      return (id) => {
        const expected = calls.find((call) => call[2] === id)?.[0];
        // Une réponse implicite (`onSuccessUpdateEmail`) porte le même identifiant, autre méthode.
        const response = responses.find(
          ([name, , callId]) => callId === id && (name === expected || name === 'error'),
        );
        if (response === undefined) throw new StalwartUnavailableError('réponse JMAP absente');
        const [name, args] = response;
        return name === 'error' ? { error: String(args.type) } : args;
      };
    },
  };
}

/** Réponse attendue sans erreur de méthode. */
export function succeeded(args: Args & { error?: string }): Args {
  if (args.error !== undefined) throw new StalwartUnavailableError(`erreur JMAP ${args.error}`);
  return args;
}

/** Refus d'un objet dans une réponse `/set`. */
export const refusal = (
  args: Args,
  field: 'notCreated' | 'notUpdated' | 'notDestroyed',
  id: string,
): SetError | undefined => (args[field] as Record<string, SetError> | null | undefined)?.[id];
