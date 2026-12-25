// Enregistrement d'un brouillon : une écriture à la fois, car chacune remplace le message et lui donne
// un nouvel identifiant, ainsi qu'à ses pièces jointes (D-76).
import { type ApiClient, ApiError, type MailDraft, type SentResult } from '../../lib/api.ts';

export interface DraftSaver {
  /** Enregistre après les écritures en cours ; rend l'identifiant du brouillon. */
  save: (draft: MailDraft) => Promise<string>;
  /** Envoie la dernière version enregistrée. */
  send: () => Promise<SentResult>;
  /** Met le brouillon à la corbeille, sous son dernier identifiant, après les écritures en cours. */
  discard: () => Promise<void>;
}

export function createDraftSaver(options: {
  api: Pick<ApiClient, 'createDraft' | 'updateDraft' | 'deleteMessage' | 'sendDraft'>;
  draftId: string | null;
  /** Message auquel on répond, donné à la création : core garde ensuite le fil. */
  inReplyTo?: string | undefined;
}): DraftSaver {
  const { api, inReplyTo } = options;
  let current = options.draftId;
  /** Envoi sans réponse claire : le message est peut-être parti. */
  let maybeSent = false;
  let queue: Promise<unknown> = Promise.resolve();
  /** Contenu d'origine d'une pièce → le même contenu dans la dernière version enregistrée. */
  const moved = new Map<string, string>();

  async function write(draft: MailDraft): Promise<string> {
    const body = {
      ...draft,
      attachments: draft.attachments.map((a) => ({
        ...a,
        blobId: moved.get(a.blobId) ?? a.blobId,
      })),
    };
    const create = () => api.createDraft(inReplyTo === undefined ? body : { ...body, inReplyTo });
    const saved =
      current === null
        ? await create()
        : await api.updateDraft(current, body).catch((error: unknown) => {
            // Absent après un envoi incertain : le recréer enverrait sans doute deux fois.
            if (maybeSent && error instanceof ApiError && error.status === 404) {
              throw new ApiError(409, '/problems/draft-already-sent');
            }
            // Supprimé dans un autre onglet ou un autre client : le texte n'est pas perdu.
            if (error instanceof ApiError && error.status === 404) return create();
            throw error;
          });
    current = saved.id;
    maybeSent = false;
    draft.attachments.forEach(({ blobId }, i) => {
      const now = saved.attachments[i]?.blobId;
      if (now !== undefined) moved.set(blobId, now);
    });
    return saved.id;
  }

  return {
    save(draft) {
      const saving = queue.then(() => write(draft));
      queue = saving.catch(() => undefined);
      return saving;
    },
    send() {
      const sending = queue.then(async () => {
        if (current === null) throw new Error('aucun brouillon enregistré');
        try {
          return await api.sendDraft(current);
        } catch (error) {
          // Seul un refus clair de core dit que rien n'est parti : 4xx, ou 507 (boîte pleine).
          maybeSent = !(
            error instanceof ApiError &&
            ((error.status >= 400 && error.status < 500) || error.status === 507)
          );
          throw error;
        }
      });
      queue = sending.catch(() => undefined);
      return sending;
    },
    discard() {
      const discarding = queue.then(async () => {
        if (current !== null) await api.deleteMessage(current);
        current = null;
      });
      queue = discarding.catch(() => undefined);
      return discarding;
    },
  };
}
