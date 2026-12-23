import { Alert, Button, Icon } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuthUser } from '../../lib/auth.ts';
import { useOnline } from '../../lib/online.ts';
import { problemMessage } from '../../lib/problems.ts';
import type { useDragToFolder } from '../../lib/use-drag-to-folder.ts';
import { ShellLayout } from '../../shell/shell-layout.tsx';
import { MailFolders } from './mail-folders.tsx';
import { useMailboxes } from './queries.ts';
import { useKeyHint } from './use-mail-keys.ts';

/** Page du mail : dossiers dans la barre latérale. */
export function MailLayout({
  user,
  title,
  current,
  search,
  drag,
  onNew,
  reading = false,
  children,
}: {
  user: AuthUser;
  title: string;
  /** Dossier affiché. */
  current?: string | undefined;
  /** Champ de recherche de la barre du haut. */
  search?: ReactNode;
  /** Messages glissés vers un dossier. */
  drag?: Pick<ReturnType<typeof useDragToFolder>, 'over' | 'handlers'>;
  /** « Nouveau message » activé dans cet onglet : remplace la navigation. */
  onNew?: (() => void) | undefined;
  /** Un message est ouvert. */
  reading?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const boxes = useMailboxes();
  const online = useOnline();
  const hint = useKeyHint();
  return (
    <ShellLayout
      user={user}
      title={t('mail.pageTitle', { name: title })}
      search={search}
      sidebar={{
        label: t('mail.folders'),
        // Pendant une lecture ou une rédaction, le bouton couvrirait le texte ou « Envoyer ».
        actionOnlyWide: reading || onNew !== undefined,
        action: (
          <Button asChild>
            <Link
              to="/mail/compose"
              {...(onNew === undefined ? hint('compose', t('mail.new')) : {})}
              onClick={(e) => {
                if (onNew === undefined || e.ctrlKey || e.metaKey || e.shiftKey) return;
                e.preventDefault();
                onNew();
              }}
            >
              <Icon name="plus" />
              {t('mail.new')}
            </Link>
          </Button>
        ),
        content: <MailFolders current={current} drag={drag} />,
      }}
    >
      <div className="flex min-w-0 flex-col gap-4">
        {!online && <Alert tone="info">{t('mail.offline')}</Alert>}
        {boxes.isError && boxes.data === undefined && (
          <Alert tone="error">{problemMessage(t, boxes.error)}</Alert>
        )}
        {children}
      </div>
    </ShellLayout>
  );
}
