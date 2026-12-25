import { Dialog } from '@newgate/ui';
import { useTranslation } from 'react-i18next';
import type { DriveNode } from '../../lib/api.ts';
import { VersionList } from './version-list.tsx';

export interface VersionsDialogProps {
  node: Pick<DriveNode, 'nodeId' | 'name'>;
  onClose: () => void;
  returnFocusTo?: () => HTMLElement | null | undefined;
  /** Faux depuis l'éditeur : il tient le fichier, et `core` refuserait la restauration. */
  canRestore?: boolean;
}

/** Versions d'un fichier (D-87) : télécharger ou restaurer, sans jamais perdre le contenu actuel. */
export function VersionsDialog({
  node,
  onClose,
  returnFocusTo,
  canRestore = true,
}: VersionsDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      title={t('drive.versions.title', { name: node.name })}
      onClose={onClose}
      {...(returnFocusTo === undefined ? {} : { returnFocusTo })}
    >
      <VersionList node={node} onClose={onClose} canRestore={canRestore} />
    </Dialog>
  );
}
