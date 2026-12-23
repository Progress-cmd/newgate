// Ce que la page Fichiers met à la disposition de ses vues.
import { createContext, useContext } from 'react';
import type { DriveNode } from '../../lib/api.ts';
import type { NodeActionContext } from './node-actions.ts';
import type { BatchResult } from './run-batch.ts';

export interface DrivePageTools {
  /** Ce que cette instance sait faire. */
  can: NodeActionContext;
  /** Dit ce qui vient d'être fait, avec de quoi le défaire. */
  notify: (message: string, undo?: () => Promise<void>) => void;
  /** Une seule action à la fois : celle-ci attend la fin de la précédente, et retire son annulation. */
  exclusive: <T>(task: () => Promise<T>) => Promise<T>;
  /** Une action est en cours. */
  busy: boolean;
  /** Affiche une erreur en haut de la page ; nul l'efface. */
  report: (error: unknown) => void;
  /** Dit les éléments d'un lot qui n'ont pas pu être traités ; rien s'il n'y en a pas. */
  reportFailures: (failed: BatchResult<DriveNode>['failed']) => void;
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
