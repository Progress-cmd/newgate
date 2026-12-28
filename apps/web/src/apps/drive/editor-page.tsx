// Page de l'éditeur Office (D-85, D-86) : une barre réduite, puis l'iframe de l'éditeur. L'iframe n'est
// jamais retirée tant qu'un texte peut s'y perdre : ni par une alerte, ni par une relecture du drive,
// ni par la fin de la session de l'appli.
import { Alert, Button, Dialog, useAnnounce } from '@newgate/ui';
import { useBlocker } from '@tanstack/react-router';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type DriveNode, type EditSession } from '../../lib/api.ts';
import { formatBytes, formatClock } from '../../lib/format.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices, useSession } from '../../lib/services.ts';
import { Landing } from '../../shell/landing.tsx';
import { extensionOf, hasEditableFormat, MAX_EDITABLE_BYTES } from './editable.ts';
import {
  COMPACT,
  DownloadButton,
  EditorLayout,
  InfoBar,
  Notice,
  RefusedOpening,
  useOpening,
} from './editor-parts.tsx';
import { createEditorSession, isCutOff, isTouchScreen } from './editor-session.ts';
import { useDriveNode } from './queries.ts';
import { VersionsDialog } from './versions-dialog.tsx';

export function EditorPage({ fileId }: { fileId: string }) {
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const { opening, attempt, retry } = useOpening(() => api.openDriveEditor(fileId));
  const [afterAlert, setAfterAlert] = useState(false);
  // Rouvert depuis la page : le verrou en place est alors le nôtre, pas celui d'une session interrompue.
  const [reopenedHere, setReopenedHere] = useState(false);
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
        session={opening.value}
        frameName={`newgate-editor-${String(attempt)}`}
        reopened={afterAlert}
        heldUntil={reopenedHere ? undefined : opening.value.lockedUntil}
        onReopen={(alerted) => {
          setAfterAlert(alerted);
          setReopenedHere(true);
          retry();
        }}
      />
    );
  }
  if (session.status === 'anonymous') return <Landing reason={session.reason} />;
  if (opening.status === 'pending') {
    return <EditorLayout file={file} status={t('drive.office.opening')} />;
  }

  const { error } = opening;
  const notEditable = error instanceof ApiError && error.type === '/problems/not-editable';
  // La raison se lit dans la taille et le nom du fichier : les attendre.
  if (notEditable && file === undefined && node.isPending) {
    return <EditorLayout file={file} status={t('drive.office.opening')} />;
  }
  const reason = () => {
    if (!notEditable) return null;
    if (file === undefined) return problemMessage(t, error);
    if (file.sizeBytes > MAX_EDITABLE_BYTES) {
      return t('drive.office.tooLarge', { limit: formatBytes(MAX_EDITABLE_BYTES, i18n.language) });
    }
    return t(
      hasEditableFormat(file.name) ? 'drive.office.wrongContent' : 'drive.office.wrongFormat',
    );
  };
  return (
    <RefusedOpening
      fileId={fileId}
      file={file}
      node={node}
      error={error}
      reason={reason()}
      retry={retry}
    />
  );
}

/**
 * Affichage de départ de l'éditeur (D-99) : compact, volet « Propriétés » fermé, barre d'état gardée dans le
 * tableur seulement (somme, moyenne). Ce que l'utilisateur change ensuite dans l'éditeur l'emporte.
 */
const UI_DEFAULTS = [
  'UIMode=compact',
  'TextSidebar=false',
  'SpreadsheetSidebar=false',
  'PresentationSidebar=false',
  'TextStatusbar=false',
  'PresentationStatusbar=false',
].join(';');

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
    ui_defaults: UI_DEFAULTS,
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

/** N'importe quelle réponse suffit, même une erreur : elle prouve que le réseau est là. */
const reachable = () =>
  fetch('/config.json', { cache: 'no-store', signal: AbortSignal.timeout(3_000) }).then(
    () => true,
    () => false,
  );

function Editor({
  fileId,
  file,
  session: access,
  frameName,
  reopened,
  heldUntil,
  onReopen,
}: {
  fileId: string;
  file: DriveNode | undefined;
  session: EditSession;
  frameName: string;
  /** Rouvert après un refus : l'éditeur a pu garder l'ancien texte, et proposer de l'écraser. */
  reopened: boolean;
  /** Fin du verrou d'une session interrompue, rendue à l'ouverture de la page seulement. */
  heldUntil: string | undefined;
  onReopen: (alerted: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const versionsButton = useRef<HTMLButtonElement>(null);
  const keyboardHelp = useId();
  const exitLabel = t('drive.office.exit', { product: t('product.name') });
  const editorOrigin = new URL(access.action).origin;
  const [editor] = useState(() =>
    createEditorSession({
      fileId,
      editorOrigin,
      accessTokenTtl: access.accessTokenTtl,
      refusedSave: access.refusedSave ?? false,
      labels: {
        exit: exitLabel,
        refused: t('drive.office.refused', { product: t('product.name') }),
        withdrawn: t('drive.office.withdrawn'),
        reduced: t('drive.office.reduced'),
      },
      frame: () =>
        document.querySelector<HTMLIFrameElement>(`iframe[name="${frameName}"]`)?.contentWindow ??
        null,
      renewToken: () => api.openDriveEditor(fileId),
      reachable,
    }),
  );
  const state = useSyncExternalStore(editor.subscribe, editor.getState);
  // L'éditeur ne dit pas s'il est en lecture : la phrase reste jusqu'à la première modification.
  const [touchHelp, setTouchHelp] = useState(isTouchScreen);
  if (touchHelp && state.unsaved) setTouchHelp(false);
  // Une première modification prouve que le fichier n'est pas en lecture seule : la phrase s'efface.
  const [held, setHeld] = useState(heldUntil);
  if (held !== undefined && state.unsaved) setHeld(undefined);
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
      if (editor.mayLose()) {
        // Pendant que le navigateur pose sa question, la cellule ouverte est examinée et enregistrée.
        event.preventDefault();
        void editor.flush();
        return;
      }
      // Sans question, la page part avant toute réponse de l'éditeur : l'enregistrement est envoyé, sans
      // garantie. Mesuré : une cellule tapée moins de 250 ms avant (un sondage), pas encore connue ici,
      // est perdue.
      editor.saveNow();
    };
    globalThis.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      globalThis.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [editor]);

  const leaving = blocker.status === 'blocked' || reopening;
  const leave = () => {
    if (blocker.status === 'blocked') blocker.proceed();
    else onReopen(state.alert !== null);
  };
  const stay = () => {
    if (blocker.status === 'blocked') blocker.reset();
    setReopening(false);
  };
  // L'état a changé pendant la question : enregistré, on part ; interrompu, l'alerte doit être lue.
  const settled = useEffectEvent(() => {
    if (editor.mayLose()) return;
    const { interrupted, alert } = editor.getState();
    if (interrupted || isCutOff(alert)) stay();
    else leave();
  });
  useEffect(() => {
    if (!leaving) return;
    // Aussi tout de suite : l'interruption peut être arrivée avant la question.
    queueMicrotask(settled);
    return editor.subscribe(settled);
  }, [leaving, editor]);

  const reopen = () => {
    if (editor.mayLose()) setReopening(true);
    else onReopen(state.alert !== null);
  };

  const focusEditor = () => {
    // Après le retrait du message, et seulement si l'éditeur est encore là.
    queueMicrotask(() => {
      const frame = document.querySelector<HTMLIFrameElement>(`iframe[name="${frameName}"]`);
      if (frame === null) return;
      frame.focus();
      editor.focusDocument();
    });
  };
  // Aucune touche ne fait sortir du texte de l'éditeur (mesuré) : un bouton de sa barre ramène ici.
  useEffect(() => {
    editor.onExit(() => {
      const target =
        document.querySelector<HTMLElement>('[data-editor-notice] button') ??
        document.querySelector<HTMLElement>('[data-editor-back]');
      target?.focus();
    });
  }, [editor]);

  // Le bandeau est déjà affiché : le résultat d'un nouvel essai doit être dit.
  const wasSaving = useRef(false);
  const saveEnded = useEffectEvent(() => {
    if (state.alert !== null) {
      announce(t(state.retryFailed ? 'drive.office.retryFailed' : 'drive.office.unsaved'));
    }
  });
  useEffect(() => {
    if (wasSaving.current && !state.saving) saveEnded();
    wasSaving.current = state.saving;
  }, [state.saving]);

  const copyButton = (
    <Button
      variant="secondary"
      className={COMPACT}
      aria-disabled={state.copy === 'preparing'}
      onClick={() => {
        if (state.copy !== 'preparing')
          editor.downloadCopy(extensionOf(file?.name ?? '') || 'docx');
      }}
    >
      {t(state.copy === 'preparing' ? 'drive.office.copyPreparing' : 'drive.office.copy')}
    </Button>
  );
  const reopenButton = (
    <Button variant="secondary" className={COMPACT} onClick={reopen}>
      {t('drive.office.reopen')}
    </Button>
  );
  const copyProblem = state.copy === 'failed' ? t('drive.office.copyFailed') : undefined;

  const refusal = () => {
    if (state.alert === 'withdrawn' || state.alert === 'reduced') {
      return (
        <Notice
          key={state.alert}
          text={t(`drive.office.${state.alert}`)}
          {...(state.unsaved ? { help: [t('drive.office.withdrawnHelp')] } : {})}
        >
          <Button variant="secondary" className={COMPACT} onClick={reopen}>
            {t(state.alert === 'reduced' ? 'drive.office.reopenReading' : 'drive.office.reopen')}
          </Button>
        </Notice>
      );
    }
    if (state.alert === 'expired') {
      return (
        <Notice
          key="expired"
          text={t('drive.office.expired')}
          {...(state.unsaved ? { help: [copyProblem ?? t('drive.office.unsavedHelp')] } : {})}
          onFocusLost={focusEditor}
        >
          {state.unsaved && copyButton}
          {reopenButton}
        </Notice>
      );
    }
    if (state.alert === 'unsaved') {
      return (
        <Notice
          key="unsaved"
          text={t('drive.office.unsaved')}
          short={t('drive.office.unsavedShort')}
          warning={copyProblem ?? t('drive.office.discardWarning')}
          {...(copyProblem === undefined
            ? { warningShort: t('drive.office.discardWarningShort') }
            : {})}
          help={[
            t(state.retryFailed ? 'drive.office.retryFailed' : 'drive.office.unsavedHelp'),
            t('drive.office.unsavedCause'),
            ...(reopened ? [t('drive.office.overwriteHelp')] : []),
          ]}
          more={
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                className={COMPACT}
                aria-disabled={state.saving}
                onClick={() => {
                  if (!state.saving) editor.retrySave();
                }}
              >
                {t('drive.office.retrySave')}
              </Button>
              {state.retryFailed && reopenButton}
            </div>
          }
          onFocusLost={focusEditor}
        >
          {copyButton}
        </Notice>
      );
    }
    if (state.phase === 'silent' || state.phase === 'failed') {
      return (
        <Notice key="silent" text={t(`drive.office.${state.phase}`)} onFocusLost={focusEditor}>
          <Button onClick={reopen}>{t('drive.office.retry')}</Button>
          <DownloadButton
            fileId={fileId}
            macros={file?.macros === true}
            label={t('drive.office.downloadSaved')}
          />
        </Notice>
      );
    }
    return null;
  };

  const refused = refusal();
  const heldText =
    held !== undefined && refused === null && !state.interrupted
      ? t('drive.office.heldUntil', { time: formatClock(held, i18n.language) })
      : undefined;
  const heldShown = heldText !== undefined;
  const announceHeld = useEffectEvent(() => {
    if (heldText !== undefined) announce(heldText);
  });
  useEffect(() => {
    if (heldShown) announceHeld();
  }, [heldShown]);

  const name = file?.name ?? t('drive.title');
  const activity =
    saving || state.saving
      ? t('drive.office.saving')
      : state.phase === 'loading'
        ? t('drive.office.opening')
        : undefined;
  const status =
    activity ?? (state.copy === 'preparing' ? t('drive.office.copyPreparing') : undefined);
  return (
    <EditorLayout
      file={file}
      status={status}
      hint={touchHelp && state.phase === 'ready' ? t('drive.office.touchHelp') : undefined}
      actions={
        // Une personne en lecture ne voit pas les anciennes versions (D-123).
        file?.access !== 'viewer' && (
          <Button
            ref={versionsButton}
            variant="ghost"
            className="shrink-0 px-2"
            onClick={() => {
              setVersions(true);
            }}
          >
            {t('drive.versions.open')}
          </Button>
        )
      }
    >
      {refused}
      {heldText !== undefined && (
        <InfoBar text={heldText}>
          <Button
            variant="ghost"
            className={COMPACT}
            onClick={() => {
              setHeld(undefined);
              // Le bouton disparaît avec le focus : l'éditeur le reprend, comme pour les autres messages.
              focusEditor();
            }}
          >
            {t('drive.office.understood')}
          </Button>
        </InfoBar>
      )}
      {state.interrupted && (
        <Notice
          text={t('drive.office.interrupted')}
          short={t('drive.office.interruptedShort')}
          onFocusLost={focusEditor}
        >
          <Button variant="secondary" className={COMPACT} onClick={editor.dismiss}>
            {t('drive.office.understood')}
          </Button>
        </Notice>
      )}
      <p id={keyboardHelp} className="sr-only">
        {t('drive.office.keyboardHelp', { label: exitLabel })}
      </p>
      <div className="relative flex min-h-0 flex-1">
        {activity !== undefined && (
          <p
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 m-auto h-fit w-fit rounded-md border border-border bg-bg px-4 py-2 text-text shadow-lg"
          >
            {activity}
          </p>
        )}
        <iframe
          name={frameName}
          title={t('drive.office.frame', { name })}
          aria-describedby={keyboardHelp}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
          // L'origine est dite : sans `src`, le navigateur n'accorderait ces droits qu'à l'appli.
          allow={`clipboard-write ${editorOrigin}; fullscreen ${editorOrigin}`}
          className="min-h-0 w-full flex-1 border-0"
        />
      </div>
      {versions && (
        <VersionsDialog
          node={file ?? { nodeId: fileId, name: t('drive.type.other') }}
          canRestore={false}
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
