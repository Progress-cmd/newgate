import { Alert, Button, cx, Spinner, useAnnounce, VisuallyHidden } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MailAddress, MessageSummary } from '../../lib/api.ts';
import type { AuthUser } from '../../lib/auth.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { ConfirmDialog } from './confirm-dialog.tsx';
import { MailLayout } from './mail-layout.tsx';
import { mailboxName, useMailboxes, useMessageList, useRefreshMail } from './queries.ts';

const names = (list: readonly MailAddress[]) =>
  list.map(({ name, email }) => (name === null || name === '' ? email : name)).join(', ');

/** Heure pour un message du jour, sinon la date. */
function shortDate(iso: string, locale: string): string {
  const date = new Date(iso);
  const today = date.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(
    locale,
    today ? { timeStyle: 'short' } : { dateStyle: 'medium' },
  ).format(date);
}

function Row({
  message,
  mailboxId,
  outgoing,
}: {
  message: MessageSummary;
  mailboxId: string;
  /** Envoyés et Brouillons : les destinataires comptent, pas l'expéditeur. */
  outgoing: boolean;
}) {
  const { t, i18n } = useTranslation();
  const people = names(outgoing ? message.to : message.from);
  const who = outgoing
    ? people === ''
      ? t('mail.list.noRecipient')
      : t('mail.list.to', { names: people })
    : people === ''
      ? t('mail.list.noSender')
      : people;
  const content = (
    <>
      <span className="flex items-baseline justify-between gap-3">
        <bdi className={cx('min-w-0 truncate', !message.seen && 'font-semibold')}>
          {!message.seen && <VisuallyHidden>{t('mail.list.unread')} </VisuallyHidden>}
          {who}
        </bdi>
        <time dateTime={message.receivedAt} className="shrink-0 text-sm text-muted">
          {shortDate(message.receivedAt, i18n.language)}
        </time>
      </span>
      <span className="flex items-baseline gap-2">
        {!message.seen && (
          <span aria-hidden="true" className="size-2 shrink-0 self-center rounded-full bg-accent" />
        )}
        <bdi className={cx('min-w-0 truncate', !message.seen && 'font-semibold')}>
          {message.subject === '' ? t('mail.list.noSubject') : message.subject}
        </bdi>
        {message.hasAttachment && (
          <span className="shrink-0 rounded-sm border border-border px-1 text-sm text-muted">
            {t('mail.list.attachment')}
          </span>
        )}
      </span>
      <bdi className="truncate text-sm text-muted">{message.preview}</bdi>
    </>
  );
  const className = 'flex min-w-0 flex-col gap-0.5 px-4 py-3 hover:bg-surface';
  return message.draft ? (
    <Link to="/mail/compose" search={{ draft: message.id }} className={className}>
      {content}
    </Link>
  ) : (
    <Link
      to="/mail/$mailboxId/$messageId"
      params={{ mailboxId, messageId: message.id }}
      className={className}
    >
      {content}
    </Link>
  );
}

/** Messages d'un dossier ; la boîte de réception par défaut. */
export function MessageList({ user, mailboxId }: { user: AuthUser; mailboxId?: string }) {
  const { t } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const refresh = useRefreshMail();
  const boxes = useMailboxes();
  const box =
    mailboxId === undefined
      ? boxes.data?.find((b) => b.role === 'inbox')
      : boxes.data?.find((b) => b.id === mailboxId);
  const current = mailboxId ?? box?.id;
  const list = useMessageList(current);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const name = box === undefined ? t('mail.title') : mailboxName(t, box);
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];

  const empty = async (id: string) => {
    setConfirming(false);
    setError(null);
    try {
      await api.emptyMailbox(id);
      announce(t('mail.announce.emptied'));
    } catch (caught) {
      setError(caught);
    }
    await refresh();
  };

  return (
    <MailLayout user={user} title={name} current={current}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="min-w-0 text-xl font-semibold [overflow-wrap:anywhere]">{name}</h1>
        <div className="flex flex-wrap gap-2">
          {(box?.role === 'trash' || box?.role === 'junk') && items.length > 0 && (
            <Button
              variant="secondary"
              onClick={() => {
                setConfirming(true);
              }}
            >
              {t(box.role === 'trash' ? 'mail.list.emptyTrash' : 'mail.list.emptyJunk')}
            </Button>
          )}
          <Button variant="secondary" disabled={list.isFetching} onClick={() => void refresh()}>
            {t('mail.refresh')}
          </Button>
        </div>
      </div>
      {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
      {list.isError && <Alert tone="error">{problemMessage(t, list.error)}</Alert>}
      {list.isPending && !boxes.isError && <Spinner label={t('app.loading')} />}
      {list.data !== undefined && items.length === 0 && (
        <p className="text-muted">{t('mail.list.empty')}</p>
      )}
      {items.length > 0 && current !== undefined && (
        <ul
          aria-label={t('mail.list.label', { name })}
          className="flex flex-col divide-y divide-border rounded-md border border-border"
        >
          {items.map((message) => (
            <li key={message.id}>
              <Row
                message={message}
                mailboxId={current}
                outgoing={message.draft || box?.role === 'sent' || box?.role === 'drafts'}
              />
            </li>
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <Button
          variant="secondary"
          className="self-center"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          {t('mail.list.more')}
        </Button>
      )}
      {confirming && box !== undefined && (
        <ConfirmDialog
          title={t('mail.list.confirmEmpty', { name })}
          text={t('mail.list.confirmEmptyText')}
          action={t('mail.actions.deleteForever')}
          onConfirm={() => void empty(box.id)}
          onClose={() => {
            setConfirming(false);
          }}
        />
      )}
    </MailLayout>
  );
}
