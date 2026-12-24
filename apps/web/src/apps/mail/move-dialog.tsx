import { Button, Dialog, Icon } from '@newgate/ui';
import { useTranslation } from 'react-i18next';
import type { Mailbox } from '../../lib/api.ts';
import { folderTree } from './folders.ts';
import { mailboxName } from './queries.ts';

/** Choix du dossier où ranger des messages : l'équivalent au clavier du glisser. */
export function MoveDialog({
  count,
  boxes,
  onChoose,
  onClose,
}: {
  count: number;
  boxes: readonly Mailbox[];
  onChoose: (box: Mailbox) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open title={t('mail.actions.moveMany', { count })} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <ul aria-label={t('mail.folders')} className="flex max-h-[50vh] flex-col overflow-y-auto">
          {folderTree(boxes, (box) => mailboxName(t, box)).map(({ box, path }) => (
            <li key={box.id}>
              <button
                type="button"
                className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 py-2 text-start hover:bg-surface"
                onClick={() => {
                  onChoose(box);
                }}
              >
                <Icon name="folder" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{path.join(' / ')}</span>
              </button>
            </li>
          ))}
        </ul>
        <Button variant="secondary" className="self-end" onClick={onClose}>
          {t('common.dialog.cancel')}
        </Button>
      </div>
    </Dialog>
  );
}
