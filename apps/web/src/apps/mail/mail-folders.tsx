import {
  Alert,
  cx,
  Icon,
  type IconName,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  QuotaMeter,
  useAnnounce,
  VisuallyHidden,
} from '@newgate/ui';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Mailbox } from '../../lib/api.ts';
import { formatBytes } from '../../lib/format.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import type { useDragToFolder } from '../../lib/use-drag-to-folder.ts';
import { ConfirmDialog } from '../../shell/confirm-dialog.tsx';
import { NameDialog } from '../../shell/name-dialog.tsx';
import { AbsenceDialog } from './absence.tsx';
import { folderTree } from './folders.ts';
import { isFull, mailboxName, useMailboxes, useMailSpace, useRefreshMail } from './queries.ts';

const ICONS: Record<NonNullable<Mailbox['role']>, IconName> = {
  inbox: 'mail',
  drafts: 'pen',
  sent: 'forward',
  archive: 'archive',
  junk: 'junk',
  trash: 'trash',
};

type Asked =
  { kind: 'new' } | { kind: 'absence' } | { kind: 'rename' | 'delete'; box: Mailbox } | null;

/** Dossiers du mail ; ceux de l'utilisateur se créent, se renomment et se suppriment ici. */
export function MailFolders({
  current,
  drag,
}: {
  current: string | undefined;
  drag: Pick<ReturnType<typeof useDragToFolder>, 'over' | 'handlers'> | undefined;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const navigate = useNavigate();
  const refresh = useRefreshMail();
  const boxes = useMailboxes();
  const space = useMailSpace();
  const location: unknown = useLocation();
  const { pathname } = location as { pathname: string };
  const [asked, setAsked] = useState<Asked>(null);
  const [error, setError] = useState<unknown>(null);
  const create = useRef<HTMLButtonElement>(null);
  const absence = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const tree = folderTree(boxes.data ?? [], (box) => mailboxName(t, box));
  const close = () => {
    setAsked(null);
  };
  /** Bouton du menu d'un dossier : il reprend le focus quand le dialogue se ferme. */
  const menuOf = (id: string) => list.current?.querySelector<HTMLElement>(`[data-menu="${id}"]`);

  const remove = async (box: Mailbox) => {
    close();
    setError(null);
    try {
      await api.deleteMailbox(box.id);
      announce(t('mail.folder.deleted', { name: box.name }));
      create.current?.focus();
      if (current === box.id) await navigate({ to: '/mail' });
    } catch (caught) {
      setError(caught);
    }
    await refresh();
  };

  return (
    <div className="flex flex-col gap-2">
      <nav aria-label={t('mail.folders')} {...drag?.handlers}>
        <ul ref={list} className="flex flex-col gap-1">
          {tree.map(({ box, depth, path }) => {
            const own = path.at(-1);
            const name = path.join(' / ');
            const here = box.id === current;
            return (
              <li
                key={box.id}
                data-drop-folder={box.id}
                className={cx(
                  'group flex items-center rounded-md',
                  here ? 'bg-tint font-semibold text-accent' : 'hover:bg-surface',
                  drag?.over === box.id && 'outline-2 -outline-offset-2 outline-accent',
                )}
              >
                <Link
                  to="/mail/$mailboxId"
                  params={{ mailboxId: box.id }}
                  draggable={false}
                  aria-current={
                    here ? (pathname.split('/').length > 3 ? 'true' : 'page') : undefined
                  }
                  aria-label={
                    box.unread > 0
                      ? t('mail.folderUnread', { name, count: box.unread })
                      : depth > 0
                        ? name
                        : undefined
                  }
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md px-3 py-2"
                  // Au-delà de quatre niveaux, le nom n'aurait plus de place.
                  style={{ paddingInlineStart: `${String(0.75 + Math.min(depth, 4))}rem` }}
                >
                  <Icon name={box.role === null ? 'folder' : ICONS[box.role]} />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{own}</span>
                  {box.unread > 0 && <span className="text-sm font-semibold">{box.unread}</span>}
                </Link>
                {box.role === null && (
                  <Menu>
                    <MenuTrigger
                      data-menu={box.id}
                      className="size-10 shrink-0 p-0 text-muted pointer-coarse:size-11"
                    >
                      <Icon name="more" />
                      <VisuallyHidden>{t('mail.folder.actionsFor', { name })}</VisuallyHidden>
                    </MenuTrigger>
                    <MenuContent
                      onCloseAutoFocus={(e) => {
                        // Le dialogue vient de prendre le focus : ne pas le lui reprendre.
                        if (document.querySelector('dialog[open]') !== null) e.preventDefault();
                      }}
                    >
                      <MenuItem
                        onSelect={() => {
                          setAsked({ kind: 'rename', box });
                        }}
                      >
                        <Icon name="pen" size={18} />
                        {t('mail.folder.rename')}
                      </MenuItem>
                      <MenuItem
                        onSelect={() => {
                          setAsked({ kind: 'delete', box });
                        }}
                      >
                        <Icon name="trash" size={18} />
                        {t('mail.folder.delete')}
                      </MenuItem>
                    </MenuContent>
                  </Menu>
                )}
              </li>
            );
          })}
        </ul>
      </nav>
      {boxes.data !== undefined && (
        <button
          ref={create}
          type="button"
          className="flex min-h-11 items-center gap-3 rounded-md px-3 py-2 text-muted hover:bg-surface"
          onClick={() => {
            setAsked({ kind: 'new' });
          }}
        >
          <Icon name="plus" />
          {t('mail.folder.new')}
        </button>
      )}
      {boxes.data !== undefined &&
        (
          [
            ['/mail/addresses', 'forward', 'mail.addresses.title'],
            ['/mail/import', 'upload', 'mail.import.title'],
          ] as const
        ).map(([to, icon, title]) => (
          <Link
            key={to}
            to={to}
            aria-current={pathname === to ? 'page' : undefined}
            className={cx(
              'flex min-h-11 items-center gap-3 rounded-md px-3 py-2',
              pathname === to ? 'bg-tint font-semibold text-accent' : 'text-muted hover:bg-surface',
            )}
          >
            <Icon name={icon} />
            {t(title)}
          </Link>
        ))}
      {boxes.data !== undefined && (
        <button
          ref={absence}
          type="button"
          className="flex min-h-11 items-center gap-3 rounded-md px-3 py-2 text-muted hover:bg-surface"
          onClick={() => {
            setAsked({ kind: 'absence' });
          }}
        >
          <Icon name="clock" />
          {t('mail.absence.title')}
        </button>
      )}
      {space.data !== undefined && (
        <QuotaMeter
          className="px-3 py-2"
          label={t('mail.space.label')}
          used={space.data.usedBytes}
          limit={space.data.limitBytes}
          valueText={t('mail.space.value', {
            used: formatBytes(space.data.usedBytes, i18n.language),
            limit: formatBytes(space.data.limitBytes, i18n.language),
          })}
          nearlyFullText={t(isFull(space.data) ? 'mail.space.none' : 'mail.space.low')}
        />
      )}
      {asked?.kind === 'absence' && (
        <AbsenceDialog returnFocusTo={() => absence.current} onClose={close} />
      )}
      {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
      {(asked?.kind === 'new' || asked?.kind === 'rename') && (
        <NameDialog
          open
          title={
            asked.kind === 'new'
              ? t('mail.folder.new')
              : t('mail.folder.renameTitle', { name: asked.box.name })
          }
          submitLabel={t(asked.kind === 'new' ? 'mail.folder.create' : 'mail.folder.save')}
          {...(asked.kind === 'new' ? {} : { initial: asked.box.name, select: 'all' as const })}
          returnFocusTo={() => (asked.kind === 'new' ? create.current : menuOf(asked.box.id))}
          onClose={close}
          onSubmit={async (value) => {
            const name = value.trim();
            setError(null);
            if (asked.kind === 'new') await api.createMailbox(name);
            else await api.renameMailbox(asked.box.id, name);
            close();
            announce(
              t(asked.kind === 'new' ? 'mail.folder.created' : 'mail.folder.renamed', { name }),
            );
            await refresh();
          }}
        />
      )}
      {asked?.kind === 'delete' && (
        <ConfirmDialog
          title={t('mail.folder.confirmDelete', { name: asked.box.name })}
          text={t('mail.folder.confirmDeleteText')}
          action={t('mail.folder.delete')}
          onConfirm={() => void remove(asked.box)}
          returnFocusTo={() => menuOf(asked.box.id)}
          onClose={close}
        />
      )}
    </div>
  );
}
