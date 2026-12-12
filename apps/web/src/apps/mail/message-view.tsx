import {
  Alert,
  Button,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuTrigger,
  useAnnounce,
} from '@newgate/ui';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MailAddress, MailMessage } from '../../lib/api.ts';
import type { AuthUser } from '../../lib/auth.ts';
import { formatDate } from '../../lib/format.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { Attachments } from './attachments.tsx';
import { ConfirmDialog } from './confirm-dialog.tsx';
import { useContentUrl } from './content-url.ts';
import { MailLayout } from './mail-layout.tsx';
import { mailboxName, useMailboxes, useMessage, useRefreshMail } from './queries.ts';
import { Loading, PageHeading, useLeaveNotice } from './screen.tsx';

/** Nom et adresse : l'adresse est toujours montrée, un nom se choisit librement. */
function People({ list }: { list: readonly MailAddress[] }) {
  const { t } = useTranslation();
  if (list.length === 0) return <>{t('mail.message.noOne')}</>;
  return (
    <ul className="flex flex-wrap gap-x-4">
      {list.map(({ name, email }, i) => (
        <li key={i} className="min-w-0 [overflow-wrap:anywhere]">
          {name !== null && name !== '' && <bdi className="font-medium">{name}</bdi>}{' '}
          <bdi className="text-muted">{`<${email}>`}</bdi>
        </li>
      ))}
    </ul>
  );
}

function Headers({ message }: { message: MailMessage }) {
  const { t, i18n } = useTranslation();
  const rows = [
    ['from', message.from],
    ['to', message.to],
    ...(message.cc.length > 0 ? ([['cc', message.cc]] as const) : []),
    ...(message.bcc.length > 0 ? ([['bcc', message.bcc]] as const) : []),
  ] as const;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
      {rows.map(([key, list]) => (
        <div key={key} className="contents">
          <dt className="text-muted">{t(`mail.message.${key}`)}</dt>
          <dd>
            <People list={list} />
          </dd>
        </div>
      ))}
      <dt className="text-muted">{t('mail.message.date')}</dt>
      <dd>
        <time dateTime={message.date}>{formatDate(message.date, i18n.language)}</time>
      </dd>
    </dl>
  );
}

/** Corps : HTML assaini dans une iframe isolée (D-77), sinon le texte, affiché comme du texte. */
function Body({ message, onError }: { message: MailMessage; onError: (error: unknown) => void }) {
  const { t } = useTranslation();
  const { api } = useServices();
  const contentUrl = useContentUrl();
  const [withImages, setWithImages] = useState<string | null>(null);
  const announce = useAnnounce();
  const frame = useRef<HTMLIFrameElement>(null);
  const plain = contentUrl(message.html?.url);

  const showImages = async () => {
    try {
      // Adresse fraîche : celles reçues à l'ouverture expirent en 5 minutes.
      const { html } = await api.getMessage(message.id);
      setWithImages(contentUrl(html?.urlWithImages));
      // Le bandeau disparaît avec son bouton : le focus passe au contenu.
      frame.current?.focus();
      announce(t('mail.announce.images'));
    } catch (error) {
      onError(error);
    }
  };

  return (
    <>
      {plain !== null && message.html?.urlWithImages != null && withImages === null && (
        <Alert tone="info">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 flex-1 basis-60">{t('mail.message.imagesBlocked')}</p>
            <Button variant="secondary" onClick={() => void showImages()}>
              {t('mail.message.showImages')}
            </Button>
          </div>
        </Alert>
      )}
      {(message.textTruncated || message.hasHtml) && plain === null && (
        <Alert tone="info">{t('mail.message.truncated')}</Alert>
      )}
      {plain === null ? (
        <div className="max-w-prose [overflow-wrap:anywhere] whitespace-pre-wrap">
          {message.text}
        </div>
      ) : (
        <iframe
          ref={frame}
          title={t('mail.message.content')}
          src={withImages ?? plain}
          // Ni script ni origine : les liens s'ouvrent dans un onglet normal.
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          className="h-[70vh] w-full rounded-md border border-border bg-white"
        />
      )}
    </>
  );
}

export function MessageView({
  user,
  mailboxId,
  messageId,
}: {
  user: AuthUser;
  mailboxId: string;
  messageId: string;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const navigate = useNavigate();
  const announce = useAnnounce();
  const leaveNotice = useLeaveNotice();
  const refresh = useRefreshMail();
  const boxes = useMailboxes();
  const query = useMessage(messageId);
  const message = query.data;
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const box = boxes.data?.find((b) => b.id === mailboxId);
  const boxName = box === undefined ? t('mail.title') : mailboxName(t, box);
  /** Dossier réel : le message a pu bouger depuis (autre appareil, retour du navigateur). */
  const actual = boxes.data?.find((b) => b.id === message?.mailboxId) ?? box;
  const withRole = (role: string) => boxes.data?.find((b) => b.role === role);

  const markRead = useEffectEvent(() => {
    // Sans effet visible s'il échoue : le message reste non lu.
    void api.updateMessage(messageId, { seen: true }).then(refresh, () => undefined);
  });
  const unread = message?.seen === false;
  useEffect(() => {
    if (unread) markRead();
  }, [unread]);

  /** Action qui fait quitter le message : retour au dossier, annoncé. */
  const leave = async (action: () => Promise<void>, announcement: string) => {
    setError(null);
    setConfirming(false);
    setBusy(true);
    try {
      await action();
      void refresh();
      announce(announcement);
      leaveNotice(announcement);
      await navigate({ to: '/mail/$mailboxId', params: { mailboxId } });
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  };
  const moveTo = (target: NonNullable<typeof box>) =>
    leave(
      () => api.updateMessage(messageId, { mailboxId: target.id }),
      t('mail.announce.moved', { name: mailboxName(t, target) }),
    );
  const inTrash = actual?.role === 'trash';
  const remove = () =>
    leave(
      () => api.deleteMessage(messageId, { permanent: inTrash }),
      t(inTrash ? 'mail.announce.deletedForever' : 'mail.announce.deleted'),
    );

  const spamTarget = withRole(actual?.role === 'junk' ? 'inbox' : 'junk');
  const subject =
    message === undefined || message.subject === '' ? t('mail.list.noSubject') : message.subject;

  return (
    <MailLayout user={user} title={message === undefined ? boxName : subject} current={mailboxId}>
      <Link
        to="/mail/$mailboxId"
        params={{ mailboxId }}
        className="self-start text-accent underline"
      >
        {t('mail.message.back', { name: boxName })}
      </Link>
      {query.isPending && <Loading queries={[query]} />}
      {query.isError && <Alert tone="error">{problemMessage(t, query.error)}</Alert>}
      {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
      {message !== undefined && (
        <>
          <PageHeading>
            <bdi>{subject}</bdi>
          </PageHeading>
          <div role="group" aria-label={t('mail.message.actions')} className="flex flex-wrap gap-2">
            {message.draft ? (
              <Button asChild>
                <Link to="/mail/compose" search={{ draft: messageId }}>
                  {t('mail.actions.edit')}
                </Link>
              </Button>
            ) : (
              <>
                <Button asChild>
                  <Link to="/mail/compose" search={{ reply: messageId }}>
                    {t('mail.actions.reply')}
                  </Link>
                </Button>
                <Button asChild variant="secondary" className="max-sm:hidden">
                  <Link to="/mail/compose" search={{ reply: messageId, all: true }}>
                    {t('mail.actions.replyAll')}
                  </Link>
                </Button>
                <Button asChild variant="secondary" className="max-sm:hidden">
                  <Link to="/mail/compose" search={{ forward: messageId }}>
                    {t('mail.actions.forward')}
                  </Link>
                </Button>
              </>
            )}
            <Menu>
              <MenuTrigger disabled={busy} className="border border-border bg-surface px-4">
                {t('mail.actions.move')}
              </MenuTrigger>
              <MenuContent align="start">
                <MenuLabel>{t('mail.actions.moveTo')}</MenuLabel>
                {boxes.data
                  ?.filter((b) => b.id !== actual?.id && b.role !== 'drafts')
                  .map((b) => (
                    <MenuItem key={b.id} onSelect={() => void moveTo(b)}>
                      {mailboxName(t, b)}
                    </MenuItem>
                  ))}
              </MenuContent>
            </Menu>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                if (inTrash) setConfirming(true);
                else void remove();
              }}
            >
              {t(inTrash ? 'mail.actions.deleteForever' : 'mail.actions.delete')}
            </Button>
            <Menu>
              <MenuTrigger disabled={busy} className="border border-border bg-surface px-4">
                {t('mail.actions.more')}
              </MenuTrigger>
              <MenuContent align="start">
                {!message.draft && (
                  <>
                    <MenuItem asChild className="sm:hidden">
                      <Link to="/mail/compose" search={{ reply: messageId, all: true }}>
                        {t('mail.actions.replyAll')}
                      </Link>
                    </MenuItem>
                    <MenuItem asChild className="sm:hidden">
                      <Link to="/mail/compose" search={{ forward: messageId }}>
                        {t('mail.actions.forward')}
                      </Link>
                    </MenuItem>
                  </>
                )}
                <MenuItem
                  onSelect={() =>
                    void leave(
                      () => api.updateMessage(messageId, { seen: false }),
                      t('mail.announce.unread'),
                    )
                  }
                >
                  {t('mail.actions.unread')}
                </MenuItem>
                {spamTarget !== undefined && !message.draft && (
                  <MenuItem onSelect={() => void moveTo(spamTarget)}>
                    {t(actual?.role === 'junk' ? 'mail.actions.notJunk' : 'mail.actions.junk')}
                  </MenuItem>
                )}
              </MenuContent>
            </Menu>
          </div>
          {message.senderVerified === false && (
            <Alert tone="error">
              {message.from[0] === undefined
                ? t('mail.message.unverifiedNoAddress')
                : t('mail.message.unverified', { address: message.from[0].email })}
            </Alert>
          )}
          <Headers message={message} />
          <Attachments message={message} onError={setError} />
          <Body message={message} onError={setError} />
        </>
      )}
      {confirming && (
        <ConfirmDialog
          title={t('mail.actions.confirmDelete')}
          text={t('mail.actions.confirmDeleteText')}
          action={t('mail.actions.deleteForever')}
          onConfirm={() => void remove()}
          onClose={() => {
            setConfirming(false);
          }}
        />
      )}
    </MailLayout>
  );
}
