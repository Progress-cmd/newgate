import {
  Alert,
  Button,
  cx,
  Icon,
  type IconName,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuTrigger,
  useAnnounce,
  VisuallyHidden,
} from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { type ComponentProps, useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MailAddress, Mailbox, MailMessage } from '../../lib/api.ts';
import { formatDate } from '../../lib/format.ts';
import { isWriting } from '../../lib/is-typing.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { folderTree } from './folders.ts';
import { Attachments } from './attachments.tsx';
import { useContentUrl } from './content-url.ts';
import { type MailView, SEARCH } from './place.ts';
import { filed, shownIn } from './filing.ts';
import { mailboxName, useMarkShown, useMessage, useRefreshCounts } from './queries.ts';
import { Loading } from './screen.tsx';
import type { Target } from './use-mail-actions.ts';
import { useKeyHint } from './use-mail-keys.ts';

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

function Headers({
  message,
  boxes,
  searched,
}: {
  message: MailMessage;
  boxes: readonly Mailbox[];
  searched: boolean;
}) {
  const { t, i18n } = useTranslation();
  // Un seul dossier, d'où il est ouvert : le titre de la liste le dit déjà.
  const own = boxes.filter((box) => message.mailboxIds.includes(box.id));
  const rows = [
    ['from', message.from],
    ['to', message.to],
    ...(message.cc.length > 0 ? ([['cc', message.cc]] as const) : []),
    ...(message.bcc.length > 0 ? ([['bcc', message.bcc]] as const) : []),
  ] as const;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 max-sm:gap-y-2">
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
      {(searched || own.length > 1) && own.length > 0 && (
        <>
          <dt className="text-muted">{t('mail.message.folders', { count: own.length })}</dt>
          <dd>
            <ul className="flex flex-wrap gap-x-4">
              {own.map((box) => (
                <li key={box.id} className="min-w-0 [overflow-wrap:anywhere]">
                  <bdi>{mailboxName(t, box)}</bdi>
                </li>
              ))}
            </ul>
          </dd>
        </>
      )}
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

const ICON_BUTTON =
  'grid size-10 shrink-0 place-items-center rounded-md border border-border hover:bg-surface aria-disabled:opacity-60 pointer-coarse:size-11';

/** Le message ouvert, à côté de sa liste ou à sa place sur un petit écran. */
export function MessagePane({
  messageId,
  folder,
  folderName,
  view,
  boxes,
  busy,
  onRead,
  onError,
  onAction,
  onMove,
  onClose,
}: {
  messageId: string;
  /** Dossier dans l'adresse de la page, ou la recherche. */
  folder: string;
  folderName: string;
  view: MailView;
  boxes: readonly Mailbox[];
  busy: boolean;
  /** Le message est lu : la page peut agir dessus. */
  onRead: (target: Target) => void;
  onError: (error: unknown) => void;
  onAction: (id: string, targets: readonly Target[]) => void;
  onMove: (target: Target, to: Mailbox) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const refreshCounts = useRefreshCounts();
  const markShown = useMarkShown();
  const hint = useKeyHint();
  const query = useMessage(messageId);
  const message = query.data;
  /** Dossier réel : le message a pu bouger depuis (autre appareil, retour du navigateur). */
  const seenFrom = folder === SEARCH ? undefined : folder;
  const actual = message === undefined ? undefined : shownIn(message, seenFrom, boxes);
  const inTrash = actual?.role === 'trash';

  const markRead = useEffectEvent(() => {
    // Sans effet visible s'il échoue : le message reste non lu.
    api.updateMessage(messageId, { seen: true }).then(
      () => {
        // La liste n'est pas relue : sous « Non lus », le message disparaîtrait pendant sa lecture.
        markShown([messageId], { seen: true });
        void refreshCounts();
      },
      () => undefined,
    );
  });
  const unread = message?.seen === false;
  useEffect(() => {
    if (unread) markRead();
  }, [unread]);

  const tell = useEffectEvent((read: MailMessage) => {
    onRead(read);
  });
  useEffect(() => {
    if (message !== undefined) tell(message);
  }, [message]);

  const heading = useRef<HTMLHeadingElement>(null);
  const loaded = message !== undefined;
  useEffect(() => {
    if (loaded && !isWriting()) heading.current?.focus();
  }, [loaded]);

  const act = (id: string) => () => {
    if (message !== undefined && !busy) onAction(id, [message]);
  };
  const iconButton = (
    id: string,
    icon: IconName,
    label: string,
    props: ComponentProps<'button'> = {},
  ) => (
    <button
      type="button"
      title={label}
      aria-disabled={busy ? true : undefined}
      className={ICON_BUTTON}
      onClick={act(id)}
      {...props}
    >
      <Icon name={icon} filled={props['aria-pressed'] === true} />
      <VisuallyHidden>{label}</VisuallyHidden>
    </button>
  );
  const replyAll = (className: string) => (
    <Link
      to="/mail/compose"
      search={{ reply: messageId, all: true }}
      className={className}
      {...hint('replyAll', t('mail.actions.replyAll'))}
    >
      {t('mail.actions.replyAll')}
    </Link>
  );

  return (
    <div className="flex min-w-0 flex-col gap-4 max-sm:gap-5">
      <Link
        to="/mail/$mailboxId"
        params={{ mailboxId: folder }}
        state={{ mailView: view }}
        className="inline-flex min-h-11 items-center gap-2 self-start text-accent underline lg:min-h-6 lg:self-end lg:text-sm"
        onClick={(e) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey) return;
          e.preventDefault();
          onClose();
        }}
      >
        {folder === SEARCH
          ? t('mail.message.backToResults')
          : t('mail.message.back', { name: folderName })}
      </Link>
      {query.isPending && <Loading queries={[query]} />}
      {query.isError && <Alert tone="error">{problemMessage(t, query.error)}</Alert>}
      {message !== undefined && (
        <>
          <h1
            ref={heading}
            tabIndex={-1}
            className="min-w-0 text-xl font-semibold outline-none [overflow-wrap:anywhere]"
          >
            <bdi>{message.subject === '' ? t('mail.list.noSubject') : message.subject}</bdi>
          </h1>
          <div
            role="group"
            aria-label={t('mail.message.actions')}
            className="@container flex flex-wrap gap-2 max-sm:gap-3"
          >
            {message.draft ? (
              <Button asChild>
                <Link to="/mail/compose" search={{ draft: messageId }}>
                  {t('mail.actions.edit')}
                </Link>
              </Button>
            ) : (
              <>
                {/* Seul sur sa ligne sur téléphone : les cinq icônes tiennent alors sur la suivante. */}
                <Button asChild className="max-sm:w-full">
                  <Link
                    to="/mail/compose"
                    search={{ reply: messageId }}
                    {...hint('reply', t('mail.actions.reply'))}
                  >
                    <Icon name="reply" size={18} />
                    {t('mail.actions.reply')}
                  </Link>
                </Button>
                <Button asChild variant="secondary" className="max-sm:hidden lg:max-2xl:hidden">
                  {replyAll('')}
                </Button>
                <Button asChild variant="secondary" className="max-sm:hidden lg:max-2xl:hidden">
                  <Link
                    to="/mail/compose"
                    search={{ forward: messageId }}
                    {...hint('forward', t('mail.actions.forward'))}
                  >
                    {t('mail.actions.forward')}
                  </Link>
                </Button>
              </>
            )}
            {actual?.role !== 'archive' &&
              !message.draft &&
              iconButton(
                'archive',
                'archive',
                t('mail.actions.archive'),
                hint('archive', t('mail.actions.archive')),
              )}
            {iconButton(
              'delete',
              'trash',
              t(inTrash ? 'mail.actions.deleteForever' : 'mail.actions.delete'),
            )}
            <Menu>
              <MenuTrigger title={t('mail.actions.move')} className={cx(ICON_BUTTON, 'px-0')}>
                <Icon name="move" />
                <VisuallyHidden>{t('mail.actions.move')}</VisuallyHidden>
              </MenuTrigger>
              <MenuContent align="start">
                <MenuLabel>{t('mail.actions.moveTo')}</MenuLabel>
                {folderTree(boxes, (b) => mailboxName(t, b))
                  .filter(
                    ({ box: b }) =>
                      b.role !== 'drafts' && filed(message, b, seenFrom, boxes) !== null,
                  )
                  .map(({ box: b, path }) => (
                    <MenuItem
                      key={b.id}
                      onSelect={() => {
                        onMove(message, b);
                      }}
                    >
                      {path.join(' / ')}
                    </MenuItem>
                  ))}
              </MenuContent>
            </Menu>
            {iconButton('follow', 'star', t('mail.actions.follow'), {
              'aria-pressed': message.flagged,
              ...hint('follow', t('mail.actions.follow')),
              className: cx(ICON_BUTTON, message.flagged && 'text-star'),
            })}
            <Menu>
              <MenuTrigger title={t('mail.actions.more')} className={cx(ICON_BUTTON, 'px-0')}>
                <Icon name="more" />
                <VisuallyHidden>{t('mail.actions.more')}</VisuallyHidden>
              </MenuTrigger>
              <MenuContent align="start">
                {!message.draft && (
                  <>
                    <MenuItem asChild className="sm:max-lg:hidden 2xl:hidden">
                      {replyAll('')}
                    </MenuItem>
                    <MenuItem asChild className="sm:max-lg:hidden 2xl:hidden">
                      <Link to="/mail/compose" search={{ forward: messageId }}>
                        {t('mail.actions.forward')}
                      </Link>
                    </MenuItem>
                  </>
                )}
                <MenuItem onSelect={act('unread')}>{t('mail.actions.unread')}</MenuItem>
                {!message.draft && (
                  <MenuItem onSelect={act(actual?.role === 'junk' ? 'notJunk' : 'junk')}>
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
          <Headers message={message} boxes={boxes} searched={folder === SEARCH} />
          <Attachments message={message} onError={onError} />
          <Body message={message} onError={onError} />
        </>
      )}
    </div>
  );
}
