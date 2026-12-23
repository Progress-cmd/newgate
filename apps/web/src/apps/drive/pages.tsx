// Pages de l'appli Fichiers, chargées à la demande par le routeur.
import { Alert, Spinner } from '@newgate/ui';
import { useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuthUser } from '../../lib/auth.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useSession } from '../../lib/services.ts';
import { RequireSession } from '../../shell/require-session.tsx';
import { ShellLayout } from '../../shell/shell-layout.tsx';
import { driveSidebar } from './drive-sidebar.tsx';
import { EditorPage } from './editor-page.tsx';
import { FolderView } from './folder-view.tsx';
import { useDriveRoot } from './queries.ts';
import { TrashView } from './trash-view.tsx';

function RootFolder({ user }: { user: AuthUser }) {
  const { t } = useTranslation();
  const root = useDriveRoot();
  if (root.data !== undefined) return <FolderView user={user} folderId={root.data.nodeId} />;
  return (
    <ShellLayout user={user} sidebar={driveSidebar('files')} title={t('drive.title')}>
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

export function DriveEditorPage() {
  const params: unknown = useParams({ strict: false });
  const fileId = (params as { fileId?: string }).fileId ?? '';
  const session = useSession();
  // Une fois entré, l'éditeur reste : la fin de la session de l'appli ne doit pas retirer un document
  // ouvert, avec le texte qui n'est peut-être pas enregistré. La page gère elle-même cette fin.
  const [entered, setEntered] = useState(false);
  if (session.status === 'authenticated' && !entered) setEntered(true);
  if (!entered) return <RequireSession>{() => null}</RequireSession>;
  return <EditorPage key={fileId} fileId={fileId} />;
}
