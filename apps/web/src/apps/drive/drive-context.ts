// Ce que la page Fichiers met à la disposition de ses vues.
import { createContext, useContext } from 'react';
import type { PageActions } from '../../shell/page-actions.tsx';
import type { NodeActionContext } from './node-actions.ts';

export interface DrivePageTools extends PageActions {
  /** Ce que cette instance sait faire. */
  can: NodeActionContext;
  /** Envoie dans ce dossier ce qui vient d'être déposé. */
  uploadDropped: (folderId: string, data: DataTransfer) => void;
  /** Élément qui prendra le focus une fois la liste relue ; à défaut, le titre. */
  focusLater: (nodeId: string) => void;
  takeFocus: () => string | null;
}

export const DrivePageContext = createContext<DrivePageTools | null>(null);

export function useDrivePage(): DrivePageTools {
  const tools = useContext(DrivePageContext);
  if (tools === null) throw new Error('DrivePageContext absent');
  return tools;
}
