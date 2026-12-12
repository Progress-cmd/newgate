import { Button, Dialog } from '@newgate/ui';
import { useTranslation } from 'react-i18next';

/** Confirmation d'une suppression ; le focus commence sur « Annuler ». */
export function ConfirmDialog({
  title,
  text,
  action,
  onConfirm,
  onClose,
}: {
  title: string;
  text: string;
  action: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open title={title} description={text} onClose={onClose}>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" data-autofocus="" onClick={onClose}>
          {t('mail.actions.cancel')}
        </Button>
        <Button variant="danger" onClick={onConfirm}>
          {action}
        </Button>
      </div>
    </Dialog>
  );
}
