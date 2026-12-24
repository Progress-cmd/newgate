// « Importer des messages » (D-106) : choisir un fichier .mbox, ranger ses libellés, envoyer, puis le bilan.
import { Alert, Button, Icon, Progress, useAnnounce } from '@newgate/ui';
import { useBlocker } from '@tanstack/react-router';
import {
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type ImportView, type Mailbox } from '../../lib/api.ts';
import type { AuthUser } from '../../lib/auth.ts';
import { formatDate } from '../../lib/format.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { ConfirmDialog } from '../../shell/confirm-dialog.tsx';
import { folderTree } from './folders.ts';
import {
  type Destination,
  firstPlan,
  MAX_SOURCES,
  pathOf,
  type Plan,
  proposed,
  type Scan,
  scanFile,
  type Source,
  TooManyLabelsError,
} from './import-plan.ts';
import { closeImport, runImport, type RunProgress, type RunReport } from './import-run.ts';
import { MailLayout } from './mail-layout.tsx';
import { mailboxName, useImports, useMailboxes, useRefreshMail } from './queries.ts';
import { focusIsLost, Loading, PageHeading } from './screen.tsx';

/** Plus gros message accepté par le serveur ; l'offre peut être plus stricte, il le dit alors. */
const MAX_MESSAGE_BYTES = 49_000_000;

const ASIDE = ['tooLarge', 'tooSlow', 'unreadable'] as const;

type Stage =
  | { kind: 'choose' }
  | { kind: 'reading'; file: File; part: number }
  | { kind: 'plan'; file: File; scan: Scan }
  | { kind: 'running'; file: File; scan: Scan; progress: RunProgress }
  | { kind: 'report'; report: RunReport };

/** Barrière de la pause : fermée, l'envoi attend entre deux lots. */
function createGate() {
  let open: (() => void) | null = null;
  let wait = Promise.resolve();
  return {
    close: () => {
      if (open === null) wait = new Promise((resolve) => (open = resolve));
    },
    open: () => {
      open?.();
      open = null;
    },
    whenOpen: () => wait,
  };
}

export function ImportContent({ user }: { user: AuthUser }) {
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const refreshMail = useRefreshMail();
  const boxes = useMailboxes();
  const imports = useImports();
  const [stage, setStage] = useState<Stage>({ kind: 'choose' });
  const [plan, setPlan] = useState<Plan>(new Map());
  const [error, setError] = useState<unknown>(null);
  const [paused, setPaused] = useState(false);
  const [asked, setAsked] = useState<ImportView | null>(null);
  /** Import en cours d'annulation ou de clôture. */
  const [closing, setClosing] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<((leave: boolean) => void) | null>(null);
  const work = useRef<AbortController | null>(null);
  const gate = useRef(createGate());
  const step = useRef<HTMLHeadingElement>(null);
  const past = useRef<HTMLHeadingElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [fileId, helpId, progressId] = [useId(), useId(), useId()];
  const { kind } = stage;
  const running = kind === 'running';
  const open = imports.data?.find(({ state }) => state === 'running');
  const undoing = imports.data?.some(({ state }) => state === 'cancelling') ?? false;

  // Chaque étape remplace la précédente : son titre reprend le focus.
  useEffect(() => {
    if (focusIsLost()) (kind === 'choose' ? picker : step).current?.focus();
  }, [kind]);
  // Page quittée : tout s'arrête, et l'import reste à continuer.
  useEffect(
    () => () => {
      work.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (!running) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
    };
  }, [running]);
  useBlocker({
    shouldBlockFn: async ({ next }) => {
      // Le lien de cette page ne fait rien quitter.
      if (!running || next.pathname === '/mail/import') return false;
      const leave = await new Promise<boolean>((answer) => {
        setLeaving(() => answer);
      });
      setLeaving(null);
      return !leave;
    },
    enableBeforeUnload: false,
  });

  const known = useMemo(() => boxes.data ?? [], [boxes.data]);
  const options = useMemo(
    () =>
      folderTree(known, (box) => mailboxName(t, box)).map(({ box, path }) => (
        <option key={box.id} value={box.id}>
          {path.join(' / ')}
        </option>
      )),
    [known, t],
  );
  const choose = useCallback((key: string, destination: Destination | null) => {
    setPlan((before) => {
      const next = new Map(before);
      if (destination === null) next.delete(key);
      else next.set(key, destination);
      return next;
    });
  }, []);

  const message = (caught: unknown) =>
    caught === 'empty'
      ? t('mail.import.noMessages')
      : typeof caught === 'number'
        ? t('mail.import.allTooLarge', { count: caught })
        : caught instanceof TooManyLabelsError
          ? t('mail.import.tooManyLabels', { count: MAX_SOURCES })
          : caught instanceof ApiError
            ? caught.type === '/problems/not-found'
              ? t('mail.import.folderGone')
              : problemMessage(t, caught)
            : // Le navigateur ne lit plus le fichier : déplacé, modifié ou débranché.
              t('mail.import.unreadable');

  const begin = () => {
    work.current?.abort();
    work.current = new AbortController();
    setError(null);
    return work.current.signal;
  };
  const restart = () => {
    work.current?.abort();
    setStage({ kind: 'choose' });
    setError(null);
    // Le champ revient au rendu suivant.
    requestAnimationFrame(() => picker.current?.focus());
  };

  const read = async (file: File) => {
    const signal = begin();
    setStage({ kind: 'reading', file, part: 0 });
    let shown = 0;
    try {
      const scan = await scanFile(file, {
        maxBytes: MAX_MESSAGE_BYTES,
        signal,
        onProgress: (part) => {
          if (part - shown < 0.01) return;
          shown = part;
          setStage({ kind: 'reading', file, part });
        },
      });
      if (signal.aborted) return;
      if (scan.messages === 0) {
        setStage({ kind: 'choose' });
        setError(scan.tooLarge > 0 ? scan.tooLarge : 'empty');
        return;
      }
      setPlan(firstPlan(scan, boxes.data ?? []));
      setStage({ kind: 'plan', file, scan });
      announce(t('mail.import.found', { count: scan.messages }));
    } catch (caught) {
      if (signal.aborted) return;
      setStage({ kind: 'choose' });
      setError(caught);
    }
  };

  const send = async (file: File, scan: Scan) => {
    const signal = begin();
    gate.current.open();
    setPaused(false);
    setStage({ kind: 'running', file, scan, progress: { done: 0, part: 0, waiting: null } });
    try {
      const known = (await api.listImports()).find(({ state }) => state === 'running');
      const { id } = known ?? (await api.startImport());
      const report = await runImport({
        ...{ api, file, plan, signal, importId: id, resumed: known !== undefined },
        maxBytes: MAX_MESSAGE_BYTES,
        whenResumed: gate.current.whenOpen,
        onProgress: (progress) => {
          if (!signal.aborted) setStage({ kind: 'running', file, scan, progress });
        },
      });
      if (!signal.aborted) {
        setStage({ kind: 'report', report });
        announce(t('mail.import.finished'));
      }
    } catch (caught) {
      if (!signal.aborted) {
        setStage({ kind: 'plan', file, scan });
        setError(caught);
      }
    }
    await Promise.all([imports.refetch(), refreshMail()]);
  };

  const close = async (view: ImportView, how: 'cancel' | 'finish') => {
    setAsked(null);
    setError(null);
    setClosing(view.id);
    // Quitter la page n'interrompt pas la demande en cours, seulement les suivantes.
    const signal = begin();
    try {
      await closeImport(
        () => (how === 'finish' ? api.finishImport(view.id) : api.cancelImport(view.id)),
        signal,
      );
      announce(t(`mail.import.${how === 'finish' ? 'finished' : 'cancelled'}`));
      if (kind === 'report') setStage({ kind: 'choose' });
    } catch (caught) {
      if (!signal.aborted) setError(caught);
    }
    await Promise.all([imports.refetch(), refreshMail()]);
    setClosing(null);
    if (focusIsLost()) past.current?.focus();
  };

  const title = (text: string) => (
    <h2 ref={step} tabIndex={-1} className="text-lg font-medium outline-none">
      {text}
    </h2>
  );

  return (
    <MailLayout user={user} title={t('mail.import.title')} reading>
      <div className="flex max-w-3xl flex-col gap-6">
        <div className="flex flex-col gap-2">
          <PageHeading>{t('mail.import.title')}</PageHeading>
          <p>{t('mail.import.intro')}</p>
        </div>
        {error !== null && <Alert tone="error">{message(error)}</Alert>}
        {boxes.isPending && <Loading queries={[boxes]} />}
        {boxes.isError && <Alert tone="error">{problemMessage(t, boxes.error)}</Alert>}

        {kind === 'choose' && boxes.data !== undefined && (
          <section className="flex flex-col gap-3">
            {open !== undefined && <Alert tone="info">{t('mail.import.resume')}</Alert>}
            {undoing && <Alert tone="info">{t('mail.import.undoing')}</Alert>}
            <div className="flex flex-col gap-1">
              <label htmlFor={fileId} className="font-medium">
                {t('mail.import.file')}
              </label>
              <input
                ref={picker}
                id={fileId}
                type="file"
                disabled={closing !== null || undoing}
                aria-describedby={helpId}
                className="max-w-full py-2 text-sm"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file !== undefined) void read(file);
                }}
              />
              <p id={helpId} className="text-sm text-muted">
                {t('mail.import.fileHelp')}
              </p>
            </div>
          </section>
        )}

        {stage.kind === 'reading' && (
          <section className="flex flex-col gap-3">
            {title(t('mail.import.reading'))}
            <p id={progressId} className="[overflow-wrap:anywhere]">
              {stage.file.name}
            </p>
            <Progress labelledBy={progressId} value={stage.part} />
            <Button variant="secondary" className="self-start" onClick={restart}>
              {t('common.dialog.cancel')}
            </Button>
          </section>
        )}

        {stage.kind === 'plan' && (
          <section className="flex flex-col gap-4">
            {title(t('mail.import.found', { count: stage.scan.messages }))}
            <p className="text-muted [overflow-wrap:anywhere]">{stage.file.name}</p>
            <p>{t('mail.import.planHelp')}</p>
            {open !== undefined && <Alert tone="info">{t('mail.import.resumePlan')}</Alert>}
            {stage.scan.ignored.length > 0 && (
              <p className="text-sm text-muted [overflow-wrap:anywhere]">
                {t('mail.import.ignored', { labels: stage.scan.ignored.join(', ') })}
              </p>
            )}
            {stage.scan.sources.some(({ role }) => role === 'trash' || role === 'junk') && (
              <p>{t('mail.import.purgedOnly')}</p>
            )}
            {stage.scan.deleted > 0 && (
              <p className="text-sm text-muted">
                {t('mail.import.deleted', { count: stage.scan.deleted })}
              </p>
            )}
            {stage.scan.tooLarge > 0 && (
              <Alert tone="info">
                {t('mail.import.tooLargeFound', { count: stage.scan.tooLarge })}
              </Alert>
            )}
            <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
              {stage.scan.sources.map((source) => (
                <SourceRow
                  key={source.key}
                  source={source}
                  chosen={plan.get(source.key)}
                  boxes={known}
                  options={options}
                  onChoose={choose}
                />
              ))}
            </ul>
            {plan.size === 0 && <p>{t('mail.import.nothingChosen')}</p>}
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={plan.size === 0 || closing !== null}
                onClick={() => void send(stage.file, stage.scan)}
              >
                {t(open === undefined ? 'mail.import.start' : 'mail.import.continue')}
              </Button>
              <Button variant="secondary" disabled={closing !== null} onClick={restart}>
                {t('mail.import.otherFile')}
              </Button>
            </div>
          </section>
        )}

        {stage.kind === 'running' && (
          <section className="flex flex-col gap-3">
            {title(t(paused ? 'mail.import.paused' : 'mail.import.running'))}
            <p id={progressId}>{t('mail.import.done', { count: stage.progress.done })}</p>
            <Progress labelledBy={progressId} value={stage.progress.part} />
            <p role="status" className="min-h-6 text-muted">
              {!paused &&
                stage.progress.waiting !== null &&
                t(`mail.import.waiting.${stage.progress.waiting}`)}
            </p>
            <p>{t('mail.import.keepOpen')}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() => {
                  if (paused) gate.current.open();
                  else gate.current.close();
                  setPaused(!paused);
                }}
              >
                {t(paused ? 'mail.import.unpause' : 'mail.import.pause')}
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  restart();
                  gate.current.open();
                }}
              >
                {t('mail.import.stop')}
              </Button>
            </div>
          </section>
        )}

        {stage.kind === 'report' && (
          <section className="flex flex-col gap-3">
            {title(t('mail.import.finished'))}
            <Counts view={stage.report.view} />
            {stage.report.view.existing > 0 && <p>{t('mail.import.existingHelp')}</p>}
            {stage.report.twins > 0 && (
              <p>{t('mail.import.twins', { count: stage.report.twins })}</p>
            )}
            {ASIDE.filter((reason) => stage.report.aside[reason].count > 0).map((reason) => (
              <Fragment key={reason}>
                <p>
                  {t(`mail.import.aside.${reason}`, { count: stage.report.aside[reason].count })}
                </p>
                <ul className="list-disc ps-6">
                  {stage.report.aside[reason].subjects.map((subject, i) => (
                    <li key={i} className="[overflow-wrap:anywhere]">
                      <bdi>{subject === '' ? t('mail.import.noSubject') : subject}</bdi>
                    </li>
                  ))}
                </ul>
              </Fragment>
            ))}
            <Button className="self-start" onClick={restart}>
              {t('mail.import.another')}
            </Button>
          </section>
        )}

        {!running && (imports.data?.length ?? 0) > 0 && (
          <section className="flex flex-col gap-3">
            <h2 ref={past} tabIndex={-1} className="text-lg font-medium outline-none">
              {t('mail.import.past')}
            </h2>
            <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
              {imports.data?.map((view) => {
                const date = formatDate(view.createdAt, i18n.language);
                const busy = closing !== null || kind === 'reading';
                return (
                  <li
                    key={view.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-4"
                  >
                    <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
                      <h3 className="font-semibold">{date}</h3>
                      <p className="text-sm text-muted">
                        {t(
                          `mail.import.state.${closing === view.id && view.state !== 'running' ? 'cancelling' : view.state}`,
                        )}
                      </p>
                      {view.state === 'cancelled' ? (
                        view.kept > 0 && <p>{t('mail.import.kept', { count: view.kept })}</p>
                      ) : (
                        <Counts view={view} />
                      )}
                    </div>
                    {view.state !== 'cancelled' && (
                      <div className="flex flex-wrap gap-2">
                        {view.state === 'running' && (
                          <Button
                            variant="secondary"
                            aria-label={t('mail.import.finishNamed', { date })}
                            aria-disabled={busy}
                            onClick={() => {
                              if (!busy) void close(view, 'finish');
                            }}
                          >
                            {t('mail.import.finish')}
                          </Button>
                        )}
                        <Button
                          variant="secondary"
                          data-cancel={view.id}
                          aria-label={t('mail.import.cancelNamed', { date })}
                          aria-disabled={busy}
                          onClick={() => {
                            if (busy) return;
                            // Déjà accepté : il ne reste qu'à aller au bout.
                            if (view.state === 'cancelling') void close(view, 'cancel');
                            else setAsked(view);
                          }}
                        >
                          {t(
                            view.state === 'cancelling'
                              ? 'mail.import.cancelAgain'
                              : 'mail.import.cancel',
                          )}
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
      {asked !== null && (
        <ConfirmDialog
          title={t('mail.import.cancelTitle')}
          text={t('mail.import.cancelText', { count: asked.imported })}
          action={t('mail.import.cancelConfirm')}
          returnFocusTo={() => document.querySelector(`[data-cancel="${CSS.escape(asked.id)}"]`)}
          onClose={() => {
            setAsked(null);
          }}
          onConfirm={() => void close(asked, 'cancel')}
        />
      )}
      {leaving !== null && (
        <ConfirmDialog
          title={t('mail.import.leaveTitle')}
          text={t('mail.import.leaveText')}
          action={t('mail.import.leave')}
          tone="primary"
          onClose={() => {
            leaving(false);
          }}
          onConfirm={() => {
            leaving(true);
          }}
        />
      )}
    </MailLayout>
  );
}

function Counts({ view }: { view: ImportView }): ReactNode {
  const { t } = useTranslation();
  const parts = (['imported', 'existing', 'refused'] as const).filter(
    (key) => key === 'imported' || view[key] > 0,
  );
  return (
    <p>{parts.map((key) => t(`mail.import.count.${key}`, { count: view[key] })).join(' · ')}</p>
  );
}

/** Un libellé du fichier : importé ou non, et où. Mémorisé : il peut y en avoir 250, sur autant de dossiers. */
const SourceRow = memo(function SourceRow({
  source,
  chosen,
  boxes,
  options,
  onChoose,
}: {
  source: Source;
  chosen: Destination | undefined;
  boxes: readonly Mailbox[];
  /** Dossiers existants, à choisir. */
  options: ReactNode;
  onChoose: (key: string, destination: Destination | null) => void;
}) {
  const { t } = useTranslation();
  const [boxId, selectId] = [useId(), useId()];
  const name = source.label === '' ? t('mail.import.noLabel') : source.label;
  const suggestion = proposed(source, boxes);
  const create = 'create' in suggestion ? suggestion.create : null;
  const target =
    chosen === undefined
      ? undefined
      : 'box' in chosen
        ? boxes.find(({ id }) => id === chosen.box)
        : null;
  const purged = target?.role === 'trash' || target?.role === 'junk';
  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label htmlFor={boxId} className="flex min-h-11 min-w-0 flex-1 basis-56 items-center gap-3">
          <input
            id={boxId}
            type="checkbox"
            className="size-5 shrink-0 accent-accent"
            checked={chosen !== undefined}
            onChange={(e) => {
              onChoose(source.key, e.target.checked ? suggestion : null);
            }}
          />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <bdi className="font-medium">{name}</bdi>{' '}
            <span className="text-muted">{t('mail.import.messages', { count: source.count })}</span>
          </span>
        </label>
        {chosen !== undefined && (
          <div className="flex min-w-0 flex-1 basis-56 items-center gap-2">
            <Icon name="folder" className="text-muted" />
            <select
              id={selectId}
              aria-label={t('mail.import.into', { name })}
              className="min-h-11 w-full min-w-0 rounded-md border border-border bg-bg px-3 py-2 text-text"
              // Un dossier supprimé entre-temps : la proposition est à refaire.
              value={target === null ? '' : (target?.id ?? 'gone')}
              onChange={(e) => {
                const { value } = e.target;
                onChoose(
                  source.key,
                  value === '' ? { create: create ?? pathOf(source.label) } : { box: value },
                );
              }}
            >
              {target === undefined && (
                <option value="gone" disabled>
                  {t('mail.import.chooseFolder')}
                </option>
              )}
              {(create !== null || target === null) && (
                <option value="">
                  {t('mail.import.create', {
                    name: (create ?? pathOf(source.label)).join(' / '),
                  })}
                </option>
              )}
              {options}
            </select>
          </div>
        )}
      </div>
      {purged && <p className="text-sm">{t('mail.import.purged')}</p>}
    </li>
  );
});
