// Page de l'éditeur de texte (D-129) : le champ, ce qu'il en est de l'enregistrement, et quoi faire quand il ne peut
// pas se faire. Le texte tapé reste à l'écran tant qu'il peut se perdre.
import { Button, Dialog, Icon, type IconName, useAnnounce } from '@newgate/ui';
import { useBlocker, useRouterState } from '@tanstack/react-router';
import type { TFunction } from 'i18next';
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
import { ApiError, type DriveNode, type DriveText } from '../../lib/api.ts';
import { downloadText } from '../../lib/download.ts';
import { formatBytes } from '../../lib/format.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices, useSession } from '../../lib/services.ts';
import { Landing } from '../../shell/landing.tsx';
import { useMedia } from '../../lib/use-media.ts';
import { isMarkdown, MAX_TEXT_BYTES } from './editable.ts';
import {
  COMPACT,
  EditorLayout,
  InfoBar,
  Notice,
  RefusedOpening,
  useOpening,
} from './editor-parts.tsx';
import { isTouchScreen } from './editor-session.ts';
import type { MarkdownFormat } from './markdown-commands.ts';
import { MarkdownPreview } from './markdown-preview.tsx';
import { createPreviewFeed } from './preview-feed.ts';
import { useDriveNode } from './queries.ts';
import { createTextSession } from './text-session.ts';
import { createTextView, encodeText } from './text-view.ts';
import { VersionsDialog } from './versions-dialog.tsx';

/** Ce qu'une réouverture garde de la précédente. */
interface Resumed {
  /** La main était déjà ici : la séance précédente n'est peut-être pas encore rendue. */
  take: boolean;
  note?: string;
}

/** Au-delà, la page n'attend plus un enregistrement pour poser sa question. */
const LEAVE_WAIT_MS = 8_000;

const ENCODINGS = {
  'utf-16le': 'UTF-16',
  'utf-16be': 'UTF-16',
  'windows-1252': 'Windows-1252',
};

/** Boutons du Markdown, dans l'ordre, avec leur touche s'ils en ont une. */
const FORMATS: readonly [MarkdownFormat, IconName, string?][] = [
  ['bold', 'bold', 'B'],
  ['italic', 'italic', 'I'],
  ['heading', 'heading'],
  ['list', 'list'],
  ['task', 'task'],
  ['link', 'link'],
];

/** En dessous, le texte et son aperçu ne tiennent pas côte à côte. */
const SIDE_BY_SIDE = '(width >= 48rem)';
type Tab = 'write' | 'show';
const TABS: readonly Tab[] = ['write', 'show'];

export function TextPage({ fileId }: { fileId: string }) {
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const session = useSession();
  const { opening, attempt, retry } = useOpening(() => api.readDriveText(fileId));
  const node = useDriveNode(fileId);
  const [resumed, setResumed] = useState<Resumed>({ take: false });
  // Dernier état connu : le nom reste affiché si la lecture suivante échoue.
  const [known, setKnown] = useState<DriveNode>();
  if (node.data !== undefined && node.data !== known) setKnown(node.data);
  const file = node.data ?? known;

  if (opening.status === 'open') {
    return (
      <TextEditor
        key={attempt}
        fileId={fileId}
        file={file}
        content={opening.value}
        resumed={resumed}
        onReopen={(next) => {
          setResumed(next);
          retry();
        }}
      />
    );
  }
  if (session.status === 'anonymous') return <Landing reason={session.reason} />;
  if (opening.status === 'pending') {
    return (
      <EditorLayout file={file} status={t('drive.text.opening')}>
        <p aria-hidden="true" className="m-auto text-muted">
          {t('drive.text.opening')}
        </p>
      </EditorLayout>
    );
  }
  const { error } = opening;
  const type = error instanceof ApiError ? error.type : '';
  const reason =
    type === '/problems/not-editable'
      ? t('drive.text.notText')
      : type === '/problems/file-too-large'
        ? t('drive.office.tooLarge', { limit: formatBytes(MAX_TEXT_BYTES, i18n.language) })
        : null;
  return (
    <RefusedOpening
      fileId={fileId}
      file={file}
      node={node}
      error={error}
      reason={reason}
      retry={retry}
      above={resumed.note !== undefined && <InfoBar text={resumed.note} />}
    />
  );
}

function phrases(t: TFunction): Record<string, string> {
  return {
    Find: t('drive.text.phrases.find'),
    Replace: t('drive.text.phrases.replace'),
    next: t('drive.text.phrases.next'),
    previous: t('drive.text.phrases.previous'),
    'match case': t('drive.text.phrases.matchCase'),
    regexp: t('drive.text.phrases.regexp'),
    'by word': t('drive.text.phrases.byWord'),
    replace: t('drive.text.phrases.replaceOne'),
    'replace all': t('drive.text.phrases.replaceAll'),
    close: t('drive.text.phrases.close'),
    'current match': t('drive.text.phrases.currentMatch'),
    'on line': t('drive.text.phrases.onLine'),
    'replaced match on line $': t('drive.text.phrases.replacedOnLine'),
    'replaced $ matches': t('drive.text.phrases.replacedMatches'),
    'Go to line': t('drive.text.phrases.goToLine'),
    go: t('drive.text.phrases.go'),
    'Control character': t('drive.text.phrases.controlCharacter'),
    'Selection deleted': t('drive.text.phrases.selectionDeleted'),
  };
}

/** « notes (copie du 2026-12-28 19.43.25).txt » : à la seconde près, aucun autre fichier ne porte ce nom. */
function copyName(t: TFunction, name: string): string {
  const date = new Date().toLocaleString('sv-SE').replaceAll(':', '.');
  // 255 caractères au plus pour le nom entier.
  const dot = name.lastIndexOf('.');
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  const short = Array.from(stem).slice(0, 100).join('');
  return `${t('drive.text.copyName', { name: short, date })}${Array.from(extension).slice(0, 20).join('')}`;
}

function TextEditor({
  fileId,
  file,
  content,
  resumed,
  onReopen,
}: {
  fileId: string;
  file: DriveNode | undefined;
  content: DriveText;
  resumed: Resumed;
  onReopen: (next: Resumed) => void;
}) {
  const { t, i18n } = useTranslation();
  const { api, uploads, config } = useServices();
  const appSession = useSession();
  const announce = useAnnounce();
  const holder = useRef<HTMLDivElement>(null);
  const versionsButton = useRef<HTMLButtonElement>(null);
  const writable = content.canWrite && !content.damaged;
  const name = file?.name ?? content.name;

  const [{ view, session, markdown, feed }] = useState(() => {
    // Le nom d'ouverture : le renommer ailleurs ne change pas l'éditeur en route.
    const asMarkdown = isMarkdown(content.name);
    const textView = createTextView({
      text: content.text,
      label: t('drive.text.field', { name: content.name }),
      phrases: phrases(t),
      readOnly: !writable,
      markdown: asMarkdown,
      onEdit: () => {
        textSession.edited();
        previewFeed.edited();
      },
    });
    textView.element.className = 'h-full';
    const textSession = createTextSession({
      server: {
        begin: (take) => api.beginDriveText(fileId, take),
        renew: (held) => api.renewDriveText(fileId, held),
        save: (held, input) => api.saveDriveText(fileId, held, input),
        end: (held) => api.endDriveText(fileId, held),
      },
      base: content,
      read: textView.read,
    });
    const previewFeed = createPreviewFeed(textView.read);
    return { view: textView, session: textSession, markdown: asMarkdown, feed: previewFeed };
  });
  const { phase, problem, stalled } = useSyncExternalStore(session.subscribe, session.getState);
  const signedOut = appSession.status === 'anonymous';
  const previewOrigin = markdown ? config.contentOrigin : null;
  const sideBySide = useMedia(SIDE_BY_SIDE);
  const tabbed = previewOrigin !== null && !sideBySide;
  const [tab, setTab] = useState<Tab>('write');
  const writing = !tabbed || tab === 'write';
  const ids = useId();
  const panel = (of: Tab) =>
    tabbed ? { id: `${ids}-${of}`, role: 'tabpanel', 'aria-labelledby': `${ids}-tab-${of}` } : {};
  const [notes, setNotes] = useState(() => [
    ...(resumed.note === undefined ? [] : [resumed.note]),
    ...(!content.canWrite && content.heldBy !== null && !content.heldBy.me
      ? [t('drive.text.readerHeld', { name: content.heldBy.name })]
      : []),
    ...(writable && content.convertedFrom !== null
      ? [t('drive.text.converted', { encoding: ENCODINGS[content.convertedFrom] })]
      : []),
    ...(writable && content.mixedLineEndings ? [t('drive.text.lineEndings')] : []),
  ]);
  const [versions, setVersions] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reopening, setReopening] = useState(false);
  // Enregistré, la page suivante se charge : ce qui serait tapé ici n'irait nulle part.
  const [departing, setDeparting] = useState(false);
  const idle = useRouterState({ select: (router) => router.status === 'idle' });
  const [wasIdle, setWasIdle] = useState(idle);
  if (idle !== wasIdle) {
    setWasIdle(idle);
    // Toujours là une fois le chargement fini : il a échoué.
    if (idle) setDeparting(false);
  }
  const [copy, setCopy] = useState<'idle' | 'busy' | 'failed'>('idle');

  // Le mode strict de React démonte et remonte aussitôt : la séance n'est rendue que si la page part vraiment.
  const parting = useRef<ReturnType<typeof setTimeout>>(undefined);
  const started = useRef(false);
  /** Le texte non enregistré est à jeter : la personne l'a choisi, ou il est dans une copie. */
  const dropped = useRef(false);
  const start = useEffectEvent(() => {
    if (started.current) return;
    started.current = true;
    if (writable) void session.start(resumed.take);
    if (!isTouchScreen()) view.focus();
  });
  useEffect(() => {
    clearTimeout(parting.current);
    holder.current?.append(view.element);
    start();
    return () => {
      parting.current = setTimeout(() => {
        // Tapé après l'enregistrement du départ, sans que la question ait été posée : enregistré quand même.
        const last = session.mayLose() && !dropped.current ? session.saveNow() : Promise.resolve();
        void last.finally(() => {
          session.abandon();
          view.destroy();
        });
      });
    };
  }, [session, view]);

  // Rien ne sert d'écrire ce qui ne s'enregistrera pas ; un texte refusé, lui, peut être raccourci.
  const frozen =
    !writable || signedOut || departing || (problem !== null && problem.kind !== 'refused');
  useEffect(() => {
    view.setReadOnly(frozen);
  }, [view, frozen]);

  // Changé ailleurs, et rien de tapé ici : la version actuelle, sans rien demander.
  const changed = problem?.kind === 'changed';
  const reload = useEffectEvent(() => {
    if (session.mayLose()) return;
    const note = t('drive.text.reloaded');
    announce(note);
    onReopen({ take: true, note });
  });
  useEffect(() => {
    if (changed) reload();
  }, [changed]);

  const save = async () => {
    if (!writable) return;
    if ((await session.saveNow()) && session.getState().problem === null) {
      announce(t('drive.text.state.saved'));
    }
  };
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key.toLowerCase() !== 's' || event.altKey || event.shiftKey) return;
    if (!event.ctrlKey && !event.metaKey) return;
    // Sinon le navigateur propose d'enregistrer la page.
    event.preventDefault();
    void save();
  });
  const onLeave = useEffectEvent((event: BeforeUnloadEvent) => {
    if (!session.mayLose()) return;
    event.preventDefault();
    void session.saveNow();
  });
  const onHidden = useEffectEvent(() => {
    // Un téléphone peut fermer sans prévenir une page passée à l'arrière-plan.
    if (document.visibilityState === 'hidden' && session.mayLose()) void session.saveNow();
  });
  const onPageHide = useEffectEvent(() => {
    if (!session.mayLose()) session.abandon();
  });
  const onPageShow = useEffectEvent((event: PageTransitionEvent) => {
    // Page gardée par le navigateur puis rendue : sa séance a pris fin en partant.
    if (event.persisted && !session.mayLose()) onReopen({ take: false });
  });
  useEffect(() => {
    const listeners = new AbortController();
    const { signal } = listeners;
    globalThis.addEventListener('keydown', onKeyDown, { signal });
    globalThis.addEventListener('beforeunload', onLeave, { signal });
    globalThis.addEventListener('pagehide', onPageHide, { signal });
    globalThis.addEventListener('pageshow', onPageShow, { signal });
    document.addEventListener('visibilitychange', onHidden, { signal });
    return () => {
      listeners.abort();
    };
  }, []);

  // Le routeur garde cette fonction : identité stable.
  const shouldBlockFn = useCallback(async () => {
    if (!session.mayLose()) {
      setDeparting(true);
      return false;
    }
    setSaving(true);
    await Promise.race([
      session.saveNow(),
      new Promise((resolve) => setTimeout(resolve, LEAVE_WAIT_MS)),
    ]);
    setSaving(false);
    const blocked = session.mayLose();
    setDeparting(!blocked);
    return blocked;
  }, [session]);
  const blocker = useBlocker({ shouldBlockFn, enableBeforeUnload: false, withResolver: true });
  const leaving = blocker.status === 'blocked' || reopening;
  const leave = () => {
    if (session.mayLose()) dropped.current = true;
    setDeparting(true);
    if (blocker.status === 'blocked') blocker.proceed();
    else onReopen({ take: changed });
  };
  const stay = () => {
    if (blocker.status === 'blocked') blocker.reset();
    setReopening(false);
  };
  // Enregistré pendant la question : elle n'a plus d'objet.
  const settled = useEffectEvent(() => {
    if (!session.mayLose()) leave();
  });
  useEffect(() => {
    if (!leaving) return;
    queueMicrotask(settled);
    return session.subscribe(settled);
  }, [leaving, session]);
  const reopen = () => {
    if (session.mayLose()) setReopening(true);
    else onReopen({ take: changed });
  };

  const encoded = () => encodeText(view.read(), content.format);
  const copyBeside = async () => {
    if (copy === 'busy') return;
    setCopy('busy');
    const target = copyName(t, name);
    const blob = new File([encoded()], target, { type: 'text/plain' });
    const sent = async (parentId: string) => {
      await uploads.add(parentId, [{ file: blob, dir: '' }]);
      return uploads.entries().findLast((entry) => entry.name === target)?.status === 'done';
    };
    try {
      const beside = file?.parentId ?? null;
      let where = 'drive.text.copied';
      let done = beside !== null && (await sent(beside));
      if (!done) {
        // Pas de dossier où écrire à côté : le sien.
        where = 'drive.text.copiedRoot';
        done = await sent((await api.getDriveRoot()).nodeId);
      }
      if (done) {
        dropped.current = true;
        const note = t(where, { name: target });
        announce(note);
        onReopen({ take: changed, note });
        return;
      }
    } catch {
      // Dit ci-dessous.
    }
    setCopy('failed');
  };

  const downloadButton = (
    <Button
      variant="secondary"
      className={COMPACT}
      onClick={() => {
        downloadText(name, encoded(), 'text/plain;charset=utf-8');
      }}
    >
      {t('drive.office.copy')}
    </Button>
  );
  const copyButton = (
    <Button
      variant="secondary"
      className={COMPACT}
      aria-disabled={copy === 'busy'}
      onClick={() => void copyBeside()}
    >
      {t(copy === 'busy' ? 'drive.text.copying' : 'drive.text.copyBeside')}
    </Button>
  );
  const unsaved = session.mayLose();
  const keep = unsaved && (
    <>
      {copyButton}
      {copy === 'failed' && downloadButton}
    </>
  );
  const focusText = () => {
    queueMicrotask(() => {
      // Caché derrière l'aperçu, le texte ne peut pas prendre le focus : son onglet le garde.
      if (writing) view.focus();
      else document.getElementById(`${ids}-tab-${tab}`)?.focus();
    });
  };

  const obstacle = () => {
    if (signedOut) {
      return (
        <Notice key="expired" text={t('drive.text.expired')}>
          {downloadButton}
          <Button variant="secondary" className={COMPACT} onClick={reopen}>
            {t('drive.text.reconnect')}
          </Button>
        </Notice>
      );
    }
    if (problem === null) {
      if (!stalled) return null;
      return (
        <Notice key="offline" text={t('drive.text.offline')} onFocusLost={focusText}>
          <Button variant="secondary" className={COMPACT} onClick={() => void save()}>
            {t('drive.office.retrySave')}
          </Button>
          {downloadButton}
        </Notice>
      );
    }
    switch (problem.kind) {
      case 'taken': {
        const who = problem.holder === '' ? t('drive.text.someone') : problem.holder;
        return (
          <Notice
            key="taken"
            text={t(unsaved ? 'drive.text.takenUnsaved' : 'drive.text.taken', { name: who })}
            onFocusLost={focusText}
          >
            {keep}
            <Button variant="secondary" className={COMPACT} onClick={reopen}>
              {t('drive.text.tryAgain')}
            </Button>
          </Notice>
        );
      }
      case 'closed': {
        const { error } = problem;
        return (
          <Notice
            key="closed"
            text={
              error instanceof ApiError && error.type === '/problems/file-too-large'
                ? t('drive.office.tooLarge', { limit: formatBytes(MAX_TEXT_BYTES, i18n.language) })
                : problemMessage(t, error)
            }
          >
            {keep}
            <Button variant="secondary" className={COMPACT} onClick={reopen}>
              {t('drive.text.tryAgain')}
            </Button>
          </Notice>
        );
      }
      case 'elsewhere':
        return (
          <Notice key="elsewhere" text={t('drive.text.elsewhere')} onFocusLost={focusText}>
            <Button variant="secondary" className={COMPACT} onClick={() => void session.takeOver()}>
              {t('drive.text.takeOver')}
            </Button>
          </Notice>
        );
      case 'changed':
        return unsaved ? (
          <Notice key="changed" text={t('drive.text.changed')} onFocusLost={focusText}>
            {keep}
            <Button variant="secondary" className={COMPACT} onClick={reopen}>
              {t('drive.text.seeCurrent')}
            </Button>
          </Notice>
        ) : null;
      case 'gone':
        return (
          <Notice key="gone" text={t('drive.text.gone')}>
            {keep}
            <Button variant="secondary" className={COMPACT} onClick={reopen}>
              {t('drive.text.tryAgain')}
            </Button>
          </Notice>
        );
      case 'refused': {
        const { error } = problem;
        const tooLarge = error instanceof ApiError && error.type === '/problems/file-too-large';
        return (
          <Notice
            key="refused"
            text={
              tooLarge
                ? t('drive.text.tooLarge', { limit: formatBytes(MAX_TEXT_BYTES, i18n.language) })
                : t('drive.text.refused', { reason: problemMessage(t, error) })
            }
            onFocusLost={focusText}
          >
            {!tooLarge && (
              <Button variant="secondary" className={COMPACT} onClick={() => void save()}>
                {t('drive.office.retrySave')}
              </Button>
            )}
            {downloadButton}
          </Notice>
        );
      }
    }
  };

  // Rien à perdre : la même page d'accueil qu'ailleurs.
  if (signedOut && !unsaved) return <Landing reason={appSession.reason} />;
  const standing = !content.canWrite
    ? t('drive.text.reader')
    : content.damaged
      ? t('drive.text.damaged')
      : null;
  return (
    <EditorLayout
      file={file}
      title={name}
      status={saving ? t('drive.text.state.saving') : undefined}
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
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-2 py-1">
        {tabbed && <Tabs ids={ids} tab={tab} onChange={setTab} />}
        {writing && (
          <>
            <div role="group" aria-label={t('drive.text.tools')} className="flex gap-1">
              {writable && (
                <>
                  <Tool icon="undo" label={t('drive.text.undo')} onClick={view.undo} />
                  <Tool icon="redo" label={t('drive.text.redo')} onClick={view.redo} />
                </>
              )}
              <Tool icon="search" label={t('drive.text.search')} onClick={view.search} />
            </div>
            {markdown && writable && (
              <div role="group" aria-label={t('drive.text.format.tools')} className="flex gap-1">
                {FORMATS.map(([format, icon, key]) => (
                  <Tool
                    key={format}
                    icon={icon}
                    label={t(`drive.text.format.${format}`)}
                    shortcut={key}
                    onClick={() => {
                      view.format(format);
                      view.focus();
                    }}
                  />
                ))}
              </div>
            )}
          </>
        )}
        {/* Rien de tapé, rien à enregistrer : le message dit déjà pourquoi on ne peut que lire. */}
        {writable && (problem === null || unsaved) && (
          <p
            data-text-state=""
            className={`ms-auto px-2 text-sm ${phase === 'failed' ? 'font-medium text-danger-text' : 'text-muted'}`}
          >
            {t(`drive.text.state.${phase}`)}
          </p>
        )}
      </div>
      {obstacle()}
      {copy === 'failed' && (
        <p role="alert" className="px-2 py-1 text-sm text-danger-text roomy:px-4">
          {t('drive.text.copyFailed')}
        </p>
      )}
      {standing !== null && <InfoBar text={standing} />}
      {notes.map((note) => (
        <InfoBar key={note} text={note}>
          <Button
            variant="ghost"
            className={COMPACT}
            onClick={() => {
              setNotes(notes.filter((other) => other !== note));
              focusText();
            }}
          >
            {t('drive.office.understood')}
          </Button>
        </InfoBar>
      ))}
      <div className="flex min-h-0 flex-1">
        <div
          ref={holder}
          data-text-editor=""
          hidden={!writing}
          className="min-w-0 flex-1"
          {...panel('write')}
        />
        {previewOrigin !== null && (
          <div
            hidden={tabbed && writing}
            className={`min-w-0 flex-1 ${tabbed ? '' : 'border-s border-border'}`}
            {...panel('show')}
          >
            <MarkdownPreview
              origin={previewOrigin}
              name={name}
              feed={feed}
              active={!tabbed || tab === 'show'}
            />
          </div>
        )}
      </div>
      {versions && (
        <VersionsDialog
          node={file ?? { nodeId: fileId, name }}
          canRestore={false}
          returnFocusTo={() => versionsButton.current}
          onClose={() => {
            setVersions(false);
          }}
        />
      )}
      <Dialog open={leaving} title={t('drive.office.leaveTitle')} onClose={stay}>
        <p>{t('drive.office.leaveText')}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button data-autofocus="" onClick={stay}>
            {t('drive.office.stay')}
          </Button>
          {downloadButton}
          <Button variant="danger" onClick={leave}>
            {t('drive.office.leave')}
          </Button>
        </div>
      </Dialog>
    </EditorLayout>
  );
}

/** Là où CodeMirror attend la touche Commande. */
const APPLE = /Mac|iPhone|iPad/.test(navigator.userAgent);

/** Bouton d'outil : son nom est lu, et dit au survol. Sur un petit écran, 44 px de haut et six par ligne. */
function Tool({
  icon,
  label,
  shortcut,
  onClick,
}: {
  icon: IconName;
  label: string;
  shortcut?: string | undefined;
  onClick: () => void;
}) {
  return (
    <Button
      variant="ghost"
      className="min-h-9 min-w-9 px-0! tight:min-h-11 tight:min-w-10"
      aria-label={label}
      aria-keyshortcuts={
        shortcut === undefined ? undefined : `${APPLE ? 'Meta' : 'Control'}+${shortcut}`
      }
      title={shortcut === undefined ? label : `${label} (${APPLE ? '⌘' : 'Ctrl+'}${shortcut})`}
      onClick={onClick}
    >
      <Icon name={icon} size={18} />
    </Button>
  );
}

/** « Écrire » et « Aperçu », sur un petit écran : un onglet au clavier, les flèches pour passer à l'autre. */
function Tabs({ ids, tab, onChange }: { ids: string; tab: Tab; onChange: (tab: Tab) => void }) {
  const { t } = useTranslation();
  return (
    <div role="tablist" aria-label={t('drive.text.preview.tabs')} className="flex">
      {TABS.map((of) => (
        <button
          key={of}
          type="button"
          role="tab"
          id={`${ids}-tab-${of}`}
          aria-controls={`${ids}-${of}`}
          aria-selected={tab === of}
          tabIndex={tab === of ? 0 : -1}
          className={`min-h-9 border-b-2 px-3 text-sm tight:min-h-11 ${
            tab === of ? 'border-accent font-semibold text-text' : 'border-transparent text-muted'
          }`}
          onClick={() => {
            onChange(of);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const other = of === 'write' ? 'show' : 'write';
            onChange(other);
            document.getElementById(`${ids}-tab-${other}`)?.focus();
          }}
        >
          {t(`drive.text.preview.${of}`)}
        </button>
      ))}
    </div>
  );
}
