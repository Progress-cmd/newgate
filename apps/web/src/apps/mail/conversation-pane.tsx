// L'échange ouvert (D-108) : ses messages du plus ancien au plus récent. Un message replié n'est qu'une ligne :
// ni son contenu, ni son cadre isolé ne sont chargés.
import {
  Alert,
  Button,
  cx,
  Icon,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  VisuallyHidden,
} from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConversationMessage, Mailbox } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import {
  BackLink,
  MessageContent,
  MessagePane,
  PaneHeading,
  type PaneProps,
  PaneToolbar,
  useMarkRead,
} from './message-pane.tsx';
import { names, shortDate } from './message-rows.tsx';
import { useConversation, useMessage } from './queries.ts';
import { Loading } from './screen.tsx';

/** Messages non lus dépliés d'office, en plus du dernier : chacun charge son contenu et devient lu. */
const MAX_UNREAD_OPEN = 5;
/** Au-delà de ces lignes repliées, l'écran descend au premier message déplié. */
const LINES_ABOVE = 5;

/** Contenu d'un message déplié, lu à ce moment-là. */
function Unfolded({
  id,
  boxes,
  onError,
}: {
  id: string;
  boxes: readonly Mailbox[];
  onError: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  const query = useMessage(id);
  useMarkRead(query.data);
  return (
    <>
      {query.isPending && <Loading queries={[query]} />}
      {query.isError && <Alert tone="error">{problemMessage(t, query.error)}</Alert>}
      {query.data !== undefined && (
        <MessageContent
          message={query.data}
          boxes={boxes}
          searched={false}
          short
          onError={onError}
        />
      )}
    </>
  );
}

function ConversationLine({
  message,
  open,
  boxes,
  onToggle,
  onError,
}: {
  message: ConversationMessage;
  open: boolean;
  boxes: readonly Mailbox[];
  onToggle: (id: string) => void;
  onError: (error: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const panel = useId();
  const people = names(message.from);
  const who = message.sent ? t('mail.list.me') : people === '' ? t('mail.list.noSender') : people;
  const bold = !message.seen && 'font-semibold';
  return (
    <li data-message={message.id} className="flex min-w-0 flex-col">
      <div className="flex items-center gap-1 pe-1">
        <h2 className="min-w-0 flex-1 text-base font-normal">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? panel : undefined}
            className="flex min-h-12 w-full min-w-0 items-center gap-2 rounded-md px-3 py-2 text-start hover:bg-surface"
            onClick={() => {
              onToggle(message.id);
            }}
          >
            <Icon
              name="chevron"
              size={16}
              className={cx('shrink-0 text-muted', open ? 'rotate-90' : 'rtl:rotate-180')}
            />
            <bdi className={cx('max-w-[45%] shrink-0 truncate', bold)}>
              {!message.seen && <VisuallyHidden>{t('mail.list.unread')} </VisuallyHidden>}
              {who}
            </bdi>
            {message.senderVerified === false && (
              <span className="shrink-0 text-danger" title={t('mail.conversation.unverified')}>
                <Icon name="shield" size={16} />
                <VisuallyHidden> {t('mail.conversation.unverified')} </VisuallyHidden>
              </span>
            )}
            <bdi className="min-w-0 flex-1 truncate text-sm text-muted">
              {open ? '' : message.preview}
            </bdi>
            {message.flagged && (
              <span className="shrink-0 text-star">
                <Icon name="star" size={16} filled />
              </span>
            )}
            {message.hasAttachment && (
              <span className="shrink-0 text-muted">
                <Icon name="paperclip" size={16} />
                <VisuallyHidden>{t('mail.list.attachment')}</VisuallyHidden>
              </span>
            )}
            <time dateTime={message.receivedAt} className="shrink-0 text-sm text-muted">
              {shortDate(message.receivedAt, i18n.language)}
            </time>
          </button>
        </h2>
        {open && (
          <Menu>
            <MenuTrigger
              title={t('mail.conversation.messageActions')}
              className="grid size-10 shrink-0 place-items-center rounded-md px-0 pointer-coarse:size-11"
            >
              <Icon name="more" />
              <VisuallyHidden>{t('mail.conversation.messageActions')}</VisuallyHidden>
            </MenuTrigger>
            <MenuContent align="end">
              <MenuItem asChild>
                <Link to="/mail/compose" search={{ reply: message.id }}>
                  {t('mail.actions.reply')}
                </Link>
              </MenuItem>
              <MenuItem asChild>
                <Link to="/mail/compose" search={{ reply: message.id, all: true }}>
                  {t('mail.actions.replyAll')}
                </Link>
              </MenuItem>
              <MenuItem asChild>
                <Link to="/mail/compose" search={{ forward: message.id }}>
                  {t('mail.actions.forward')}
                </Link>
              </MenuItem>
            </MenuContent>
          </Menu>
        )}
      </div>
      {open && (
        <div id={panel} className="flex min-w-0 flex-col gap-4 px-3 pt-1 pb-4">
          <Unfolded id={message.id} boxes={boxes} onError={onError} />
        </div>
      )}
    </li>
  );
}

/** Ce qui se déplie d'office : le dernier message, et les derniers non lus. */
function firstUnfolded(items: readonly ConversationMessage[]): ReadonlySet<string> {
  const unread = items.filter((m) => !m.seen).slice(-MAX_UNREAD_OPEN);
  return new Set([...unread, ...items.slice(-1)].map((m) => m.id));
}

export function ConversationPane(props: PaneProps) {
  const { messageId, folder, boxes, onRead, onError } = props;
  const { t } = useTranslation();
  const { conversation, items } = useConversation(messageId);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string> | null>(null);
  // Une seule fois : un message arrivé pendant la lecture reste replié, et non lu.
  if (unfolded === null && items.length > 0) setUnfolded(firstUnfolded(items));

  /** Les messages montrés qui sont dans le dossier regardé : les seuls qu'une action touche. */
  const targets = useMemo(
    () => items.filter((m) => m.mailboxIds.includes(folder)).reverse(),
    [items, folder],
  );
  const last = items.at(-1);
  const subject = targets[0]?.subject ?? last?.subject ?? '';
  const alone = items.length === 1 && !conversation.hasNextPage;

  const tell = useEffectEvent(() => {
    if (last !== undefined && !alone) onRead({ id: messageId, subject, replyTo: last.id, targets });
  });
  useEffect(() => {
    tell();
  }, [items]);

  const lines = useRef<HTMLOListElement>(null);
  const ready = unfolded !== null;
  const scroll = useEffectEvent(() => {
    const first = items.findIndex((m) => unfolded?.has(m.id));
    if (first > LINES_ABOVE) lines.current?.children[first]?.scrollIntoView({ block: 'start' });
  });
  useEffect(() => {
    if (ready) scroll();
  }, [ready]);

  // Un message seul se lit comme d'habitude.
  if (alone && last?.id === messageId) return <MessagePane {...props} />;
  return (
    <div className="flex min-w-0 flex-col gap-4 max-sm:gap-5">
      <BackLink {...props} />
      {conversation.isPending && <Loading queries={[conversation]} />}
      {conversation.isError && <Alert tone="error">{problemMessage(t, conversation.error)}</Alert>}
      {last !== undefined && (
        <>
          <PaneHeading subject={subject} />
          <PaneToolbar
            {...props}
            label={t('mail.conversation.actions')}
            replyTo={last.id}
            targets={targets}
          />
          {conversation.hasNextPage && (
            <Button
              variant="secondary"
              className="self-start"
              aria-disabled={conversation.isFetchingNextPage ? true : undefined}
              onClick={() => {
                if (!conversation.isFetchingNextPage) void conversation.fetchNextPage();
              }}
            >
              {t('mail.conversation.older')}
            </Button>
          )}
          <ol
            ref={lines}
            aria-label={t('mail.conversation.label')}
            className="flex flex-col divide-y divide-border rounded-md border border-border"
          >
            {items.map((message) => (
              <ConversationLine
                key={message.id}
                message={message}
                open={unfolded?.has(message.id) === true}
                boxes={boxes}
                onError={onError}
                onToggle={(id) => {
                  setUnfolded((before) => {
                    const next = new Set(before);
                    if (!next.delete(id)) next.add(id);
                    return next;
                  });
                }}
              />
            ))}
          </ol>
        </>
      )}
    </div>
  );
}
