// Signature d'une adresse (D-107) : la lire, la changer, la retirer en vidant le texte.
import { Alert, Button, Dialog } from '@newgate/ui';
import type { RichTextHandle } from '@newgate/ui/rich-text';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MailSignature } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { type Editor, editorLabels, loadEditor } from './editor.ts';
import { useSignatures, useSignatureShown } from './queries.ts';
import { Loading } from './screen.tsx';

export function SignatureDialog({
  address,
  onClose,
  onSaved,
}: {
  address: string;
  onClose: () => void;
  onSaved: (saved: MailSignature) => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const signatures = useSignatures();
  const editor = useQuery({
    queryKey: ['mail', 'editor'],
    queryFn: loadEditor,
    staleTime: Infinity,
  });
  const error = signatures.error ?? editor.error;
  const ready = signatures.data !== undefined && editor.data !== undefined;
  return (
    <Dialog
      open
      dismissible={!busy}
      title={t('mail.addresses.signature.title', { address })}
      onClose={onClose}
    >
      {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
      {ready ? (
        <SignatureForm
          address={address}
          initial={signatures.data.find(({ email }) => email === address)?.html ?? ''}
          Editor={editor.data}
          busy={busy}
          onBusy={setBusy}
          onClose={onClose}
          onSaved={onSaved}
        />
      ) : (
        <>
          {error === null && <Loading queries={[signatures, editor]} />}
          <Button variant="secondary" className="self-end" onClick={onClose}>
            {t('common.dialog.cancel')}
          </Button>
        </>
      )}
    </Dialog>
  );
}

function SignatureForm({
  address,
  initial,
  Editor,
  busy,
  onBusy,
  onClose,
  onSaved,
}: {
  address: string;
  initial: string;
  Editor: Editor;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
  onSaved: (saved: MailSignature) => void;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const shown = useSignatureShown();
  const [start] = useState(initial);
  const [html, setHtml] = useState(start);
  const [error, setError] = useState<unknown>(null);
  const editor = useRef<RichTextHandle>(null);
  const textId = useId();
  // L'éditeur arrive après l'ouverture du dialogue.
  useEffect(() => {
    editor.current?.focus();
  }, []);
  const save = async () => {
    if (busy) return;
    onBusy(true);
    setError(null);
    try {
      const saved = await api.saveSignature({ email: address, html });
      shown(saved);
      onSaved(saved);
    } catch (caught) {
      setError(caught);
      onBusy(false);
      editor.current?.focus();
    }
  };
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex flex-col gap-1">
        <span id={textId} className="font-medium">
          {t('mail.addresses.signature.text')}
        </span>
        <Editor
          ref={editor}
          initialHtml={start}
          labels={editorLabels(t)}
          labelledBy={textId}
          readOnly={busy}
          short
          onChange={setHtml}
        />
        <p className="text-sm text-muted">{t('mail.addresses.signature.help')}</p>
      </div>
      {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          {t('common.dialog.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {t('mail.addresses.signature.save')}
        </Button>
      </div>
    </form>
  );
}
