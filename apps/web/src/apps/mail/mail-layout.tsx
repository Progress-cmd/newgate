import { Alert, Button } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuthUser } from '../../lib/auth.ts';
import { useOnline } from '../../lib/online.ts';
import { problemMessage } from '../../lib/problems.ts';
import { ShellLayout } from '../../shell/shell-layout.tsx';
import { mailboxName, useMailboxes } from './queries.ts';

/** Page du mail : dossiers à gauche, repliés derrière un bouton sur petit écran. */
export function MailLayout({
  user,
  title,
  current,
  onNew,
  children,
}: {
  user: AuthUser;
  title: string;
  /** Dossier affiché. */
  current?: string | undefined;
  /** « Nouveau message » activé dans cet onglet : remplace la navigation. */
  onNew?: (() => void) | undefined;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const boxes = useMailboxes();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const foldersId = useId();
  const close = () => {
    setOpen(false);
  };
  return (
    <ShellLayout user={user} title={t('mail.pageTitle', { name: title })}>
      <div className="flex flex-col gap-4 md:grid md:grid-cols-[13rem_minmax(0,1fr)] md:items-start md:gap-6">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Button asChild className="md:w-full">
              <Link
                to="/mail/compose"
                onClick={(e) => {
                  close();
                  if (onNew === undefined || e.ctrlKey || e.metaKey || e.shiftKey) return;
                  e.preventDefault();
                  onNew();
                }}
              >
                {t('mail.new')}
              </Link>
            </Button>
            <Button
              variant="secondary"
              className="md:hidden"
              aria-expanded={open}
              aria-controls={foldersId}
              onClick={() => {
                setOpen((value) => !value);
              }}
            >
              {t('mail.folders')}
            </Button>
          </div>
          <nav
            id={foldersId}
            aria-label={t('mail.folders')}
            className={open ? undefined : 'max-md:hidden'}
          >
            <ul className="flex flex-col gap-1">
              {boxes.data?.map((box) => {
                const name = mailboxName(t, box);
                return (
                  <li key={box.id}>
                    <Link
                      to="/mail/$mailboxId"
                      params={{ mailboxId: box.id }}
                      aria-current={box.id === current ? 'page' : undefined}
                      aria-label={
                        box.unread > 0
                          ? t('mail.folderUnread', { name, count: box.unread })
                          : undefined
                      }
                      className="flex items-center justify-between gap-2 rounded-md px-3 py-2 hover:bg-surface aria-[current=page]:bg-surface aria-[current=page]:font-semibold"
                      onClick={close}
                    >
                      <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
                      {box.unread > 0 && (
                        <span className="text-sm font-semibold">{box.unread}</span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          {!online && <Alert tone="info">{t('mail.offline')}</Alert>}
          {boxes.isError && boxes.data === undefined && (
            <Alert tone="error">{problemMessage(t, boxes.error)}</Alert>
          )}
          {children}
        </div>
      </div>
    </ShellLayout>
  );
}
