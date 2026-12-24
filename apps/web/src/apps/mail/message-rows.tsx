import { cx, Icon, VisuallyHidden } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ListedMessage, MailAddress } from '../../lib/api.ts';
import { initials } from '../../shell/account-menu.tsx';
import type { MailView } from './place.ts';
import { groupOf } from './groups.ts';

/** Prénom d'une personne « Prénom Nom », pour que tous ceux d'un échange tiennent ; sinon le nom entier. */
const shortName = (name: string) => {
  const first = /^([^\s@]{3,}) [^\s@]+$/u.exec(name)?.[1] ?? name;
  return looksLikeMe(first) ? name : first;
};

/**
 * Un nom qui se lirait « moi » : lettres seules, sans accent, et tout alphabet qui ressemble au nôtre. C'est le mot
 * des messages envoyés d'ici ; un inconnu qui le prend montre son adresse.
 */
function looksLikeMe(name: string): boolean {
  const letters = name.normalize('NFKD').replace(/\P{L}/gu, '').toLowerCase();
  return (
    letters === 'moi' ||
    letters === 'me' ||
    (letters.length <= 3 && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(letters))
  );
}

/** Noms à montrer ; `me` : à la place des messages envoyés d'ici. */
export const names = (list: readonly (MailAddress & { me?: boolean })[], me = '') =>
  list
    .map((person) => {
      if (person.me === true) return me;
      const { name, email } = person;
      if (name === null || name === '' || name === email) return email;
      // Un nom qui se fait passer pour une adresse : la vraie est montrée aussi.
      return name.includes('@') || looksLikeMe(name) ? `${name} <${email}>` : name;
    })
    .join(', ');

/** Heure pour un message du jour, sinon la date, sans l'année en cours. */
export function shortDate(iso: string, locale: string): string {
  const date = new Date(iso);
  const now = new Date();
  return new Intl.DateTimeFormat(
    locale,
    date.toDateString() === now.toDateString()
      ? { timeStyle: 'short' }
      : date.getFullYear() === now.getFullYear()
        ? { day: 'numeric', month: 'short' }
        : { dateStyle: 'medium' },
  ).format(date);
}

export interface RowHandlers {
  onCheck: (id: string, extend: boolean) => void;
  onFollow: (id: string) => void;
}

/** Une ligne de la liste : la pastille devient une case à cocher au survol, au focus et pendant une sélection. */
export const MessageRow = memo(function MessageRow({
  message,
  folder,
  view,
  outgoing,
  opened,
  replace,
  fromList,
  checked,
  selecting,
  onCheck,
  onFollow,
}: RowHandlers & {
  /** Un message, ou un échange par son dernier message. */
  message: ListedMessage;
  /** Dossier dans l'adresse de la page, ou la recherche. */
  folder: string;
  view: MailView;
  /** Envoyés et Brouillons : les destinataires comptent, pas l'expéditeur. */
  outgoing: boolean;
  /** Son message est ouvert à côté. */
  opened: boolean;
  /** Un message est déjà ouvert : celui-ci prend sa place dans l'historique. */
  replace: boolean;
  /** La liste est l'étape d'avant dans l'historique. */
  fromList: boolean;
  checked: boolean;
  selecting: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { conversation } = message;
  const group = groupOf(message);
  const seen = group.every((m) => m.seen);
  const flagged = group.some((m) => m.flagged);
  const several = conversation !== undefined && conversation.count > 1;
  const count = several ? `${String(conversation.count)}${conversation.more ? '+' : ''}` : null;
  const people = several
    ? names(
        conversation.people.map((p) => ({
          ...p,
          name: p.name === null ? null : shortName(p.name),
        })),
        t('mail.list.me'),
      )
    : names(outgoing ? message.to : message.from);
  const who = several
    ? people
    : outgoing
      ? people === ''
        ? t('mail.list.noRecipient')
        : t('mail.list.to', { names: people })
      : people === ''
        ? t('mail.list.noSender')
        : people;
  const [first] = outgoing ? message.to : message.from;
  const letters = initials(
    (first?.name ?? '') === '' ? (first?.email ?? '?') : (first?.name ?? ''),
  );
  const subject = message.subject === '' ? t('mail.list.noSubject') : message.subject;
  const bold = !seen && 'font-semibold';
  const content = (
    <>
      <span className="flex items-baseline justify-between gap-3">
        <bdi className={cx('min-w-0 truncate', bold)}>
          {!seen && <VisuallyHidden>{t('mail.list.unread')} </VisuallyHidden>}
          {who}
        </bdi>
        {count !== null && (
          <span className="-ms-2 me-auto shrink-0 text-sm text-muted">
            <span aria-hidden="true">({count})</span>
            <VisuallyHidden>
              {' '}
              {t('mail.list.messages', { count: conversation?.count ?? 0 })}{' '}
            </VisuallyHidden>
          </span>
        )}
        <time dateTime={message.receivedAt} className="shrink-0 text-sm text-muted">
          {shortDate(message.receivedAt, i18n.language)}
        </time>
      </span>
      <span className="flex items-center gap-2">
        {!seen && <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-accent" />}
        {message.answered && (
          <span className="text-muted">
            <Icon name="reply" size={16} />
            <VisuallyHidden>{t('mail.list.answered')} </VisuallyHidden>
          </span>
        )}
        <bdi className={cx('min-w-0 truncate', bold)}>{subject}</bdi>
        {(conversation?.hasAttachment ?? message.hasAttachment) && (
          <span className="ms-auto text-muted">
            <Icon name="paperclip" size={16} />
            <VisuallyHidden>{t('mail.list.attachment')}</VisuallyHidden>
          </span>
        )}
      </span>
      <bdi className="truncate text-sm text-muted">{message.preview}</bdi>
    </>
  );
  const className = 'flex min-w-0 flex-1 flex-col gap-0.5 py-3 rounded-sm max-sm:gap-1 max-sm:py-4';
  return (
    <li
      data-node={message.id}
      draggable
      className={cx(
        'group flex items-center gap-2 px-2 max-sm:gap-3 max-sm:ps-3',
        checked || opened ? 'bg-tint' : 'hover:bg-surface',
        opened && 'shadow-[inset_3px_0_0_var(--ng-color-accent)]',
      )}
    >
      <span className="relative grid size-10 shrink-0 place-items-center pointer-coarse:size-11">
        <input
          type="checkbox"
          checked={checked}
          aria-label={t('mail.list.select', { subject })}
          className={cx(
            'peer absolute inset-0 z-10 m-auto size-6 cursor-pointer accent-accent',
            // Au doigt, toute la pastille coche.
            'pointer-coarse:size-full pointer-coarse:opacity-0 pointer-coarse:checked:size-6 pointer-coarse:checked:opacity-100',
            !checked && !selecting && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
          )}
          onChange={(event) => {
            // Un clic, donc, dont on lit la touche Maj.
            onCheck(message.id, (event.nativeEvent as MouseEvent).shiftKey);
          }}
        />
        <span
          aria-hidden="true"
          className={cx(
            'grid size-9 place-items-center rounded-full bg-tint text-sm font-semibold text-accent peer-focus-visible:opacity-0',
            opened && 'bg-bg',
            checked || selecting
              ? 'opacity-0 pointer-coarse:peer-not-checked:opacity-100'
              : 'pointer-fine:group-hover:opacity-0',
          )}
        >
          {letters}
        </span>
      </span>
      {message.draft && !several ? (
        <Link to="/mail/compose" search={{ draft: message.id }} className={className}>
          {content}
        </Link>
      ) : (
        <Link
          to="/mail/$mailboxId/$messageId"
          params={{ mailboxId: folder, messageId: message.id }}
          state={{ mailView: view, mailFromList: fromList }}
          replace={replace}
          aria-current={opened ? 'page' : undefined}
          className={className}
        >
          {content}
        </Link>
      )}
      <button
        type="button"
        aria-pressed={flagged}
        aria-label={t('mail.list.follow', { subject })}
        className={cx(
          'grid size-9 shrink-0 place-items-center rounded-md pointer-coarse:size-11 hover:bg-bg',
          flagged ? 'text-star' : 'text-muted',
        )}
        onClick={() => {
          onFollow(message.id);
        }}
      >
        <Icon name="star" size={18} filled={flagged} />
      </button>
    </li>
  );
});
