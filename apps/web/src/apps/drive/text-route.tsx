// Route de l'éditeur de texte, chargée à la demande avec CodeMirror.
import { EditedFile } from './edited-file.tsx';
import { TextPage } from './text-page.tsx';

export function DriveTextPage() {
  return <EditedFile>{(fileId) => <TextPage fileId={fileId} />}</EditedFile>;
}
