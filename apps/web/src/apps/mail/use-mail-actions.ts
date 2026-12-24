// Ranger, marquer, suivre et supprimer des messages (D-102) : la même chose pour un message ouvert, une ligne ou
// une sélection, avec l'annulation et le bilan des échecs.
import { useTranslation } from 'react-i18next';
import type { Mailbox } from '../../lib/api.ts';
import { runBatch } from '../../lib/run-batch.ts';
import { useServices } from '../../lib/services.ts';
import type { PageActions } from '../../shell/page-actions.tsx';
import { filed } from './filing.ts';
import {
  mailboxName,
  type MessageMarks,
  useMarkShown,
  useMovedShown,
  useRefreshMail,
} from './queries.ts';

/** Ce qu'il faut savoir d'un message pour agir dessus, et revenir en arrière. */
export interface Target {
  id: string;
  mailboxIds: readonly string[];
  subject: string;
  seen: boolean;
  flagged: boolean;
  draft: boolean;
}

/** Un message, ou les messages d'un échange dans le dossier regardé, du plus récent au plus ancien. */
export type Group = readonly Target[];

/** `folder` : dossier regardé, absent dans une recherche. */
export function useMailActions(
  page: PageActions,
  boxes: readonly Mailbox[],
  folder: string | undefined,
) {
  const { t } = useTranslation();
  const { api } = useServices();
  const refresh = useRefreshMail();
  const markShown = useMarkShown();
  const movedShown = useMovedShown();
  const withRole = (role: Mailbox['role']) => boxes.find((b) => b.role === role);

  /** Applique à chacun ; dit ce qui a échoué ; rend ce qui est fait. */
  const each = async (targets: readonly Target[], act: (target: Target) => Promise<void>) => {
    page.report(null);
    const { done, failed } = await runBatch(targets, act);
    page.reportFailures(
      failed.map(({ item, error }) => ({
        item: { name: item.subject === '' ? t('mail.list.noSubject') : item.subject },
        error,
      })),
    );
    return done;
  };
  const undoing =
    (done: readonly Target[], back: (target: Target) => Promise<void>) => async () => {
      const undone = await each(done, back);
      await refresh();
      if (undone.length > 0) page.notify(t('common.undo.done'));
    };

  // Rien à faire : rien ne part, et l'annulation de l'action précédente reste.
  const move = async (targets: readonly Target[], to: Mailbox) => {
    const plans = new Map(
      targets.flatMap((m) => {
        const plan = filed(m, to, folder, boxes);
        return plan === null ? [] : [[m.id, plan] as const];
      }),
    );
    const moving = targets.filter((m) => plans.has(m.id));
    if (moving.length === 0) return;
    await page.exclusive(async () => {
      movedShown(new Map([...plans].map(([id, plan]) => [id, plan.mailboxIds])), boxes);
      const done = await each(moving, (m) =>
        api.updateMessage(m.id, plans.get(m.id)?.changes ?? {}),
      );
      void refresh();
      if (done.length === 0) return;
      page.notify(
        to.role === 'trash'
          ? t('mail.done.deleted', { count: done.length })
          : t('mail.done.moved', { count: done.length, name: mailboxName(t, to) }),
        undoing(done, (m) => api.updateMessage(m.id, { mailboxIds: [...m.mailboxIds] })),
      );
    });
  };

  const mark = async (targets: readonly Target[], marks: MessageMarks, text: string) => {
    const [key] = Object.keys(marks) as (keyof MessageMarks)[];
    const changing = targets.filter((m) => key !== undefined && m[key] !== marks[key]);
    if (key === undefined || changing.length === 0) return;
    const showBefore = (m: Target) => {
      markShown([m.id], { [key]: m[key] });
    };
    await page.exclusive(async () => {
      markShown(
        changing.map((m) => m.id),
        marks,
      );
      const done = await each(changing, (m) => api.updateMessage(m.id, marks));
      const kept = new Set(done.map((m) => m.id));
      changing.filter((m) => !kept.has(m.id)).forEach(showBefore);
      void refresh();
      if (done.length === 0) return;
      page.notify(
        t(text, { count: done.length }),
        undoing(done, async (m) => {
          await api.updateMessage(m.id, { [key]: m[key] });
          showBefore(m);
        }),
      );
    });
  };

  return {
    move,
    destroy: (targets: readonly Target[]) =>
      page.exclusive(async () => {
        const done = await each(targets, (m) => api.deleteMessage(m.id, { permanent: true }));
        void refresh();
        if (done.length > 0) page.notify(t('mail.done.destroyed', { count: done.length }));
      }),
    read: (targets: readonly Target[], seen: boolean) =>
      mark(targets, { seen }, seen ? 'mail.done.read' : 'mail.done.unread'),
    follow: (targets: readonly Target[], flagged: boolean) =>
      mark(targets, { flagged }, flagged ? 'mail.done.followed' : 'mail.done.unfollowed'),
    withRole,
  };
}
export type MailActions = ReturnType<typeof useMailActions>;
