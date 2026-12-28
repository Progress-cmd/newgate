// Pages de l'appli Fichiers, chargées à la demande par le routeur.
import { RequireSession } from '../../shell/require-session.tsx';
import { DrivePage } from './drive-page.tsx';
import { EditedFile } from './edited-file.tsx';
import { EditorPage } from './editor-page.tsx';

export function DriveBrowserPage() {
  return <RequireSession>{(user) => <DrivePage user={user} />}</RequireSession>;
}

export function DriveEditorPage() {
  return <EditedFile>{(fileId) => <EditorPage fileId={fileId} />}</EditedFile>;
}
