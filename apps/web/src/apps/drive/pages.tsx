// Pages de l'appli Fichiers, chargées à la demande par le routeur.
import { useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { useSession } from '../../lib/services.ts';
import { RequireSession } from '../../shell/require-session.tsx';
import { DrivePage } from './drive-page.tsx';
import { EditorPage } from './editor-page.tsx';

export function DriveBrowserPage() {
  return <RequireSession>{(user) => <DrivePage user={user} />}</RequireSession>;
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
