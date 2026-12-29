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
import {
  type ComponentProps,
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { MailAddress, Mailbox, MailMessage } from '../../lib/api.ts';
import { formatDate } from '../../lib/format.ts';
import { isWriting } from '../../lib/is-typing.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { folderTree } from './folders.ts';
import { Attachments, isInvitation } from './attachments.tsx';
import { useContentUrl } from './content-url.ts';
import { type MailView, SEARCH } from './place.ts';
import { filed, shownIn } from './filing.ts';
import { mailboxName, useMarkShown, useMessage, useRefreshCounts } from './queries.ts';
import { Loading } from './screen.tsx';
import { SenderContact } from './sender-contact.tsx';
import type { Group } from './groups.ts';
import { useKeyHint } from './use-mail-keys.ts';

/** À part : elle apporte les calculs de dates de l'agenda, inutiles aux autres messages. */
const InvitationCard = lazy(async () => ({
  default: (await import('./invitation-card.tsx')).InvitationCard,
}));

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
          <dd className="flex min-w-0 flex-wrap items-center gap-x-4">
            <People list={list} />
            {key === 'from' && <SenderContact message={message} boxes={boxes} />}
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
function Body({
  message,
  from,
  onError,
}: {
  message: MailMessage;
  from: string | undefined;
  onError: (error: unknown) => void;
}) {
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
          title={
            from === undefined
              ? t('mail.message.content')
              : t('mail.conversation.content', { name: from })
          }
          src={withImages ?? plain}
          // Ni script ni origine : les liens s'ouvrent dans un onglet normal.
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          className={cx(
            'w-full rounded-md border border-border bg-white',
            from === undefined ? 'h-[70vh]' : 'h-[50vh]',
          )}
        />
      )}
    </>
  );
}

/** Un message non lu qui s'affiche devient lu. */
export function useMarkRead(message: MailMessage | undefined) {
  const { api } = useServices();
  const refreshCounts = useRefreshCounts();
  const markShown = useMarkShown();
  const markRead = useEffectEvent(() => {
    if (message === undefined) return;
    const { id } = message;
    // Sans effet visible s'il échoue : le message reste non lu.
    api.updateMessage(id, { seen: true }).then(
      () => {
        // La liste n'est pas relue : sous « Non lus », le message disparaîtrait pendant sa lecture.
        markShown([id], { seen: true });
        void refreshCounts();
      },
      () => undefined,
    );
  });
  const unread = message?.seen === false;
  useEffect(() => {
    if (unread) markRead();
  }, [unread]);
}

/** Avertissement, en-têtes, pièces jointes et corps d'un message. */
export function MessageContent({
  message,
  boxes,
  searched,
  from,
  onError,
}: {
  message: MailMessage;
  boxes: readonly Mailbox[];
  /** Vu dans une recherche : son dossier est dit. */
  searched: boolean;
  /** Parmi d'autres messages : son auteur, pour nommer un cadre moins haut. */
  from?: string;
  onError: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {message.senderVerified === false && (
        <Alert tone="error">
          {message.from[0] === undefined
            ? t('mail.message.unverifiedNoAddress')
            : t('mail.message.unverified', { address: message.from[0].email })}
        </Alert>
      )}
      <Headers message={message} boxes={boxes} searched={searched} />
      {!message.draft && message.attachments.some(isInvitation) && (
        <Suspense>
          <InvitationCard message={message} />
        </Suspense>
      )}
      <Attachments message={message} onError={onError} />
      <Body message={message} from={from} onError={onError} />
    </>
  );
}

const ICON_BUTTON =
  'grid size-10 shrink-0 place-items-center rounded-md border border-border hover:bg-surface aria-disabled:opacity-60 pointer-coarse:size-11';

/** Ce que les deux volets, message et échange, reçoivent de la page. */
export interface PaneProps {
  messageId: string;
  /** Dossier dans l'adresse de la page, ou la recherche. */
  folder: string;
  folderName: string;
  view: MailView;
  boxes: readonly Mailbox[];
  busy: boolean;
  /** Lu : la page peut agir dessus. */
  onRead: (opened: Opened) => void;
  onError: (error: unknown) => void;
  onAction: (id: string, groups: readonly Group[]) => void;
  onMove: (targets: Group, to: Mailbox) => void;
  onClose: () => void;
}

/** Ce qui est ouvert, message ou échange. */
export interface Opened {
  id: string;
  subject: string;
  /** Message auquel les touches répondent. */
  replyTo: string;
  targets: Group;
}

/** Retour à la liste, sauf dans un nouvel onglet. */
export function BackLink({
  folder,
  folderName,
  view,
  onClose,
}: Pick<PaneProps, 'folder' | 'folderName' | 'view' | 'onClose'>) {
  const { t } = useTranslation();
  return (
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
  );
}

/** Objet de ce qui est ouvert ; il prend le focus en arrivant. */
export function PaneHeading({ subject }: { subject: string }) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!isWriting()) heading.current?.focus();
  }, []);
  return (
    <h1
      ref={heading}
      tabIndex={-1}
      className="min-w-0 text-xl font-semibold outline-none [overflow-wrap:anywhere]"
    >
      <bdi>{subject === '' ? t('mail.list.noSubject') : subject}</bdi>
    </h1>
  );
}

/** Répondre, ranger, suivre : la barre d'un message, ou celle d'un échange. */
export function PaneToolbar({
  label,
  replyTo,
  draft = false,
  targets,
  folder,
  boxes,
  busy,
  onAction,
  onMove,
}: Pick<PaneProps, 'folder' | 'boxes' | 'busy' | 'onAction' | 'onMove'> & {
  label: string;
  /** Message auquel on répond, ou brouillon à reprendre. */
  replyTo: string;
  draft?: boolean;
  /** Messages touchés ; aucun : on ne peut que répondre. */
  targets: Group;
}) {
  const { t } = useTranslation();
  const hint = useKeyHint();
  /** Dossier réel : le message a pu bouger depuis (autre appareil, retour du navigateur). */
  const seenFrom = folder === SEARCH ? undefined : folder;
  const [newest] = targets;
  const actual = newest === undefined ? undefined : shownIn(newest, seenFrom, boxes);
  const followed = targets.some((m) => m.flagged);
  const act = (id: string) => () => {
    if (!busy) onAction(id, [targets]);
  };
  const iconButton = (
    id: string,
    icon: IconName,
    text: string,
    props: ComponentProps<'button'> = {},
  ) => (
    <button
      type="button"
      title={text}
      aria-disabled={busy ? true : undefined}
      className={ICON_BUTTON}
      onClick={act(id)}
      {...props}
    >
      <Icon name={icon} filled={props['aria-pressed'] === true} />
      <VisuallyHidden>{text}</VisuallyHidden>
    </button>
  );
  const replyAll = (className: string) => (
    <Link
      to="/mail/compose"
      search={{ reply: replyTo, all: true }}
      className={className}
      {...hint('replyAll', t('mail.actions.replyAll'))}
    >
      {t('mail.actions.replyAll')}
    </Link>
  );
  return (
    <div role="group" aria-label={label} className="@container flex flex-wrap gap-2 max-sm:gap-3">
      {draft ? (
        <Button asChild>
          <Link to="/mail/compose" search={{ draft: replyTo }}>
            {t('mail.actions.edit')}
          </Link>
        </Button>
      ) : (
        <>
          {/* Seul sur sa ligne sur téléphone : les cinq icônes tiennent alors sur la suivante. */}
          <Button asChild className="max-sm:w-full">
            <Link
              to="/mail/compose"
              search={{ reply: replyTo }}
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
              search={{ forward: replyTo }}
              {...hint('forward', t('mail.actions.forward'))}
            >
              {t('mail.actions.forward')}
            </Link>
          </Button>
        </>
      )}
      {newest !== undefined && (
        <>
          {actual?.role !== 'archive' &&
            !draft &&
            iconButton(
              'archive',
              'archive',
              t('mail.actions.archive'),
              hint('archive', t('mail.actions.archive')),
            )}
          {iconButton(
            'delete',
            'trash',
            t(actual?.role === 'trash' ? 'mail.actions.deleteForever' : 'mail.actions.delete'),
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
                    b.role !== 'drafts' &&
                    targets.some((m) => filed(m, b, seenFrom, boxes) !== null),
                )
                .map(({ box: b, path }) => (
                  <MenuItem
                    key={b.id}
                    onSelect={() => {
                      onMove(targets, b);
                    }}
                  >
                    {path.join(' / ')}
                  </MenuItem>
                ))}
            </MenuContent>
          </Menu>
          {iconButton('follow', 'star', t('mail.actions.follow'), {
            'aria-pressed': followed,
            ...hint('follow', t('mail.actions.follow')),
            className: cx(ICON_BUTTON, followed && 'text-star'),
          })}
        </>
      )}
      {(!draft || newest !== undefined) && (
        <Menu>
          <MenuTrigger title={t('mail.actions.more')} className={cx(ICON_BUTTON, 'px-0')}>
            <Icon name="more" />
            <VisuallyHidden>{t('mail.actions.more')}</VisuallyHidden>
          </MenuTrigger>
          <MenuContent align="start">
            {!draft && (
              <>
                <MenuItem asChild className="sm:max-lg:hidden 2xl:hidden">
                  {replyAll('')}
                </MenuItem>
                <MenuItem asChild className="sm:max-lg:hidden 2xl:hidden">
                  <Link to="/mail/compose" search={{ forward: replyTo }}>
                    {t('mail.actions.forward')}
                  </Link>
                </MenuItem>
              </>
            )}
            {newest !== undefined && (
              <MenuItem onSelect={act('unread')}>{t('mail.actions.unread')}</MenuItem>
            )}
            {newest !== undefined && !draft && (
              <MenuItem onSelect={act(actual?.role === 'junk' ? 'notJunk' : 'junk')}>
                {t(actual?.role === 'junk' ? 'mail.actions.notJunk' : 'mail.actions.junk')}
              </MenuItem>
            )}
          </MenuContent>
        </Menu>
      )}
    </div>
  );
}

/** Le message ouvert, à côté de sa liste ou à sa place sur un petit écran. */
export function MessagePane(props: PaneProps) {
  const { messageId, folder, boxes, onRead, onError } = props;
  const { t } = useTranslation();
  const query = useMessage(messageId);
  const message = query.data;
  useMarkRead(message);

  const tell = useEffectEvent((read: MailMessage) => {
    onRead({ id: messageId, subject: read.subject, replyTo: messageId, targets: [read] });
  });
  useEffect(() => {
    if (message !== undefined) tell(message);
  }, [message]);

  return (
    <div className="flex min-w-0 flex-col gap-4 max-sm:gap-5">
      <BackLink {...props} />
      {query.isPending && <Loading queries={[query]} />}
      {query.isError && <Alert tone="error">{problemMessage(t, query.error)}</Alert>}
      {message !== undefined && (
        <>
          <PaneHeading subject={message.subject} />
          <PaneToolbar
            {...props}
            label={t('mail.message.actions')}
            replyTo={messageId}
            draft={message.draft}
            targets={[message]}
          />
          <MessageContent
            message={message}
            boxes={boxes}
            searched={folder === SEARCH}
            onError={onError}
          />
        </>
      )}
    </div>
  );
}
