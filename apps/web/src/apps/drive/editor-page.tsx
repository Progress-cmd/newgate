// Page de l'éditeur Office (D-85, D-86) : une barre réduite, puis l'iframe de l'éditeur. L'iframe n'est
// jamais retirée tant qu'un texte peut s'y perdre : ni par une alerte, ni par une relecture du drive,
// ni par la fin de la session de l'appli.
import { Alert, Button, Dialog } from '@newgate/ui';
import { Link, useBlocker } from '@tanstack/react-router';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type DriveNode, type EditSession } from '../../lib/api.ts';
import { formatBytes } from '../../lib/format.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices, useSession } from '../../lib/services.ts';
import { Landing } from '../../shell/landing.tsx';
import { useDocumentTitle } from '../../shell/use-document-title.ts';
import { extensionOf, hasEditableFormat, MAX_EDITABLE_BYTES } from './editable.ts';
import { createEditorSession } from './editor-session.ts';
import { useDriveNode } from './queries.ts';
import { startDownload } from './start-download.ts';
import { VersionsDialog } from './versions-dialog.tsx';

type Opening =
  | { status: 'pending' }
  | { status: 'open'; session: EditSession }
  | { status: 'refused'; error: unknown };

/** Ouvre la session d'édition, hors du cache des requêtes : une relecture rechargerait l'éditeur. */
function useOpening(fileId: string) {
  const { api } = useServices();
  const [attempt, setAttempt] = useState(1);
  const [opening, setOpening] = useState<Opening>({ status: 'pending' });
  const asked = useRef(0);
  useEffect(() => {
    if (asked.current === attempt) return;
    asked.current = attempt;
    api.openDriveEditor(fileId).then(
      (session) => {
        setOpening({ status: 'open', session });
      },
      (error: unknown) => {
        setOpening({ status: 'refused', error });
      },
    );
  }, [api, attempt, fileId]);
  const retry = () => {
    setOpening({ status: 'pending' });
    setAttempt((n) => n + 1);
  };
  return { opening, attempt, retry };
}

export function EditorPage({ fileId }: { fileId: string }) {
  const { t, i18n } = useTranslation();
  const { opening, attempt, retry } = useOpening(fileId);
  const session = useSession();
  const node = useDriveNode(fileId);
  // Dernier état connu : le nom reste affiché si la lecture suivante échoue.
  const [known, setKnown] = useState<DriveNode>();
  if (node.data !== undefined && node.data !== known) setKnown(node.data);
  const file = node.data ?? known;

  if (opening.status === 'open') {
    return (
      <Editor
        key={attempt}
        fileId={fileId}
        file={file}
        session={opening.session}
        frameName={`newgate-editor-${String(attempt)}`}
        onReopen={retry}
      />
    );
  }
  if (session.status === 'anonymous') return <Landing reason={session.reason} />;
  if (opening.status === 'pending') {
    return <EditorLayout file={file} status={t('drive.office.opening')} />;
  }

  const { error } = opening;
  if (error instanceof ApiError && error.status === 404) {
    return (
      <EditorLayout file={undefined} title={t('drive.office.notFound')}>
        <p className="p-4">{t('drive.office.notFoundText')}</p>
      </EditorLayout>
    );
  }
  const notEditable = error instanceof ApiError && error.type === '/problems/not-editable';
  // La raison se lit dans la taille et le nom du fichier : les attendre.
  if (notEditable && file === undefined && node.isPending) {
    return <EditorLayout file={file} status={t('drive.office.opening')} />;
  }
  const reason = () => {
    if (!notEditable || file === undefined) return problemMessage(t, error);
    if (file.sizeBytes > MAX_EDITABLE_BYTES) {
      return t('drive.office.tooLarge', { limit: formatBytes(MAX_EDITABLE_BYTES, i18n.language) });
    }
    return t(
      hasEditableFormat(file.name) ? 'drive.office.wrongContent' : 'drive.office.wrongFormat',
    );
  };
  return (
    <EditorLayout file={file}>
      <Notice text={reason()}>
        {!notEditable && <Button onClick={retry}>{t('drive.office.retry')}</Button>}
        <DownloadButton fileId={fileId} />
      </Notice>
    </EditorLayout>
  );
}

/** Barre réduite (retour, nom, actions), contenu sur toute la hauteur restante, lien vers la source. */
function EditorLayout({
  file,
  title,
  status,
  actions,
  children,
}: {
  file: DriveNode | undefined;
  title?: string;
  /** Ce que fait l'éditeur, annoncé poliment. */
  status?: string | undefined;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const heading = title ?? file?.name ?? t('drive.title');
  useDocumentTitle(t('drive.pageTitle', { name: heading }));
  return (
    <div className="flex h-dvh flex-col bg-bg text-text">
      <header className="flex items-center gap-2 border-b border-border px-2 py-1">
        <Button asChild variant="ghost" className="shrink-0 px-2">
          {typeof file?.parentId === 'string' ? (
            <Link to="/drive/$folderId" params={{ folderId: file.parentId }}>
              {t('drive.office.back')}
            </Link>
          ) : (
            <Link to="/drive">{t('drive.office.back')}</Link>
          )}
        </Button>
        <h1 className="min-w-0 flex-1 truncate text-md font-semibold" title={heading}>
          {heading}
        </h1>
        <p role="status" className="shrink-0 text-sm text-muted empty:hidden">
          {status}
        </p>
        {actions}
      </header>
      <main className="flex min-h-0 flex-1 flex-col">{children}</main>
      <footer className="border-t border-border px-2 text-sm text-muted">
        <Link to="/source" className="inline-flex min-h-6 items-center underline">
          {t('footer.source')}
        </Link>
      </footer>
    </div>
  );
}

/** Message d'erreur et ce qu'on peut y faire. */
function Notice({
  text,
  help,
  children,
}: {
  text: string;
  help?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="p-2">
      <Alert tone="error">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="min-w-0 flex-[1_1_16rem]">
            <p className="font-medium">{text}</p>
            {help !== undefined && <p className="text-sm text-text">{help}</p>}
          </div>
          <div className="flex flex-wrap gap-2">{children}</div>
        </div>
      </Alert>
    </div>
  );
}

/** Le dernier contenu enregistré dans NewGate, sans passer par l'éditeur. */
function DownloadButton({ fileId }: { fileId: string }) {
  const { t } = useTranslation();
  const { api } = useServices();
  const [error, setError] = useState<unknown>(null);
  const download = async () => {
    setError(null);
    try {
      startDownload((await api.issueDriveDownload(fileId)).url);
    } catch (caught) {
      setError(caught);
    }
  };
  return (
    <>
      <Button variant="secondary" onClick={() => void download()}>
        {t('drive.download')}
      </Button>
      {error !== null && <p className="self-center text-sm">{problemMessage(t, error)}</p>}
    </>
  );
}

/** Envoie le jeton dans le corps d'un formulaire, jamais dans une adresse ; rien n'en reste dans la page. */
function postSession(session: EditSession, language: string, target: string): void {
  const form = document.createElement('form');
  form.method = 'post';
  form.action = `${session.action}&lang=${encodeURIComponent(language)}`;
  form.target = target;
  form.hidden = true;
  const fields = {
    access_token: session.accessToken,
    access_token_ttl: String(session.accessTokenTtl),
  };
  for (const [name, value] of Object.entries(fields)) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.append(input);
  }
  document.body.append(form);
  form.submit();
  form.remove();
}

function Editor({
  fileId,
  file,
  session: access,
  frameName,
  onReopen,
}: {
  fileId: string;
  file: DriveNode | undefined;
  session: EditSession;
  frameName: string;
  onReopen: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const versionsButton = useRef<HTMLButtonElement>(null);
  const [editor] = useState(() =>
    createEditorSession({
      editorOrigin: new URL(access.action).origin,
      frame: () =>
        document.querySelector<HTMLIFrameElement>(`iframe[name="${frameName}"]`)?.contentWindow ??
        null,
      renewToken: () => api.openDriveEditor(fileId),
    }),
  );
  const state = useSyncExternalStore(editor.subscribe, editor.getState);
  const [versions, setVersions] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reopening, setReopening] = useState(false);

  const submitted = useRef(false);
  const post = useEffectEvent(() => {
    // Une seule fois : un second envoi rechargerait l'éditeur.
    if (submitted.current) return;
    submitted.current = true;
    postSession(access, i18n.language, frameName);
  });
  useEffect(() => {
    editor.start();
    post();
    return () => {
      editor.stop();
    };
  }, [editor]);

  // Le routeur garde ces fonctions : identité stable.
  const shouldBlockFn = useCallback(async () => {
    setSaving(true);
    const saved = await editor.flush();
    setSaving(false);
    return !saved;
  }, [editor]);
  const blocker = useBlocker({ shouldBlockFn, enableBeforeUnload: false, withResolver: true });

  // Fermeture ou rechargement de l'onglet : la question est celle du navigateur.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!editor.getState().unsaved) return;
      event.preventDefault();
      // Pendant que le navigateur pose sa question, l'enregistrement part.
      void editor.flush();
    };
    globalThis.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      globalThis.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [editor]);

  const leaving = blocker.status === 'blocked' || reopening;
  const leave = () => {
    if (blocker.status === 'blocked') blocker.proceed();
    else onReopen();
  };
  const stay = () => {
    if (blocker.status === 'blocked') blocker.reset();
    setReopening(false);
  };
  // L'état a changé pendant la question : enregistré, on part ; interrompu, l'alerte doit être lue.
  const settled = useEffectEvent(() => {
    const { unsaved, alert } = editor.getState();
    if (unsaved) return;
    if (alert === 'interrupted') stay();
    else leave();
  });
  useEffect(() => {
    if (!leaving) return;
    // Aussi tout de suite : l'interruption peut être arrivée avant la question.
    queueMicrotask(settled);
    return editor.subscribe(settled);
  }, [leaving, editor]);

  const reopen = () => {
    if (state.unsaved) setReopening(true);
    else onReopen();
  };

  const copyButton = (
    <Button
      variant="secondary"
      aria-disabled={state.copy === 'preparing'}
      onClick={() => {
        if (state.copy !== 'preparing')
          editor.downloadCopy(extensionOf(file?.name ?? '') || 'docx');
      }}
    >
      {t(state.copy === 'preparing' ? 'drive.office.copyPreparing' : 'drive.office.copy')}
    </Button>
  );
  const copyProblem = state.copy === 'failed' ? t('drive.office.copyFailed') : undefined;

  const notice = () => {
    if (state.alert === 'interrupted') {
      return (
        <Notice text={t('drive.office.interrupted')}>
          <Button variant="secondary" onClick={editor.dismiss}>
            {t('drive.office.understood')}
          </Button>
        </Notice>
      );
    }
    if (state.alert !== null) {
      const expired = state.alert === 'expired';
      return (
        <Notice
          text={t(expired ? 'drive.office.expired' : 'drive.office.unsaved')}
          help={copyProblem ?? (state.unsaved ? t('drive.office.unsavedHelp') : undefined)}
        >
          {copyButton}
          {expired && (
            <Button variant="secondary" onClick={reopen}>
              {t('drive.office.reopen')}
            </Button>
          )}
        </Notice>
      );
    }
    if (state.phase === 'silent' || state.phase === 'failed') {
      return (
        <Notice text={t(`drive.office.${state.phase}`)}>
          <Button onClick={reopen}>{t('drive.office.retry')}</Button>
          <DownloadButton fileId={fileId} />
        </Notice>
      );
    }
    return null;
  };

  const name = file?.name ?? t('drive.title');
  const status = saving
    ? t('drive.office.saving')
    : state.phase === 'loading'
      ? t('drive.office.opening')
      : undefined;
  return (
    <EditorLayout
      file={file}
      status={status}
      actions={
        <Button
          ref={versionsButton}
          variant="ghost"
          className="shrink-0 px-2"
          disabled={file === undefined}
          onClick={() => {
            setVersions(true);
          }}
        >
          {t('drive.versions.open')}
        </Button>
      }
    >
      {notice()}
      <iframe
        name={frameName}
        title={t('drive.office.frame', { name })}
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
        allow="clipboard-write; fullscreen"
        className="min-h-0 w-full flex-1 border-0"
      />
      {versions && file !== undefined && (
        <VersionsDialog
          node={file}
          returnFocusTo={() => versionsButton.current}
          onClose={() => {
            setVersions(false);
          }}
        />
      )}
      <Dialog open={leaving} title={t('drive.office.leaveTitle')} onClose={stay}>
        <p>{t('drive.office.leaveText')}</p>
        {copyProblem !== undefined && <Alert tone="error">{copyProblem}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button data-autofocus="" onClick={stay}>
            {t('drive.office.stay')}
          </Button>
          {copyButton}
          <Button variant="danger" onClick={leave}>
            {t('drive.office.leave')}
          </Button>
        </div>
      </Dialog>
    </EditorLayout>
  );
}
