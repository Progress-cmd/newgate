// Pages de l'appli Fichiers, chargées à la demande par le routeur.
import { Alert, Spinner } from '@newgate/ui';
import { useParams } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import type { AuthUser } from '../../lib/auth.ts';
import { problemMessage } from '../../lib/problems.ts';
import { RequireSession } from '../../shell/require-session.tsx';
import { ShellLayout } from '../../shell/shell-layout.tsx';
import { FolderView } from './folder-view.tsx';
import { useDriveRoot } from './queries.ts';
import { TrashView } from './trash-view.tsx';

function RootFolder({ user }: { user: AuthUser }) {
  const { t } = useTranslation();
  const root = useDriveRoot();
  if (root.data !== undefined) return <FolderView user={user} folderId={root.data.nodeId} />;
  return (
    <ShellLayout user={user} title={t('drive.title')}>
      {root.isError ? (
        <Alert tone="error">{problemMessage(t, root.error)}</Alert>
      ) : (
        <Spinner label={t('app.loading')} />
      )}
    </ShellLayout>
  );
}

export function DriveRootPage() {
  return <RequireSession>{(user) => <RootFolder user={user} />}</RequireSession>;
}

export function DriveFolderPage() {
  // Le routeur importe ce fichier : son type y est circulaire (any), d'où la lecture par unknown.
  const params: unknown = useParams({ strict: false });
  const folderId = (params as { folderId?: string }).folderId ?? '';
  return (
    <RequireSession>
      {(user) => <FolderView key={folderId} user={user} folderId={folderId} />}
    </RequireSession>
  );
}

export function DriveTrashPage() {
  return <RequireSession>{(user) => <TrashView user={user} />}</RequireSession>;
}
