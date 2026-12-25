// Compressions, extractions, copies et mots de passe de documents en cours (D-113, D-115, D-124) : avancement, annulation, et ce qu'il faut en dire à la fin.
import { Button, Icon, Progress, useAnnounce, VisuallyHidden } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import type { TFunction } from 'i18next';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ArchiveJob } from '../../lib/api.ts';
import { formatPercent } from '../../lib/format.ts';
import { useServices } from '../../lib/services.ts';
import { OpenPasswordDialog } from './archive-dialogs.tsx';
import { isOpenJob, useArchiveJobs, useRefreshDrive, useShowArchiveJob } from './queries.ts';

/** Fichiers laissés de côté nommés à l'écran. */
const NAMED = 3;
/** Un succès sans rien à signaler quitte l'écran de lui-même. */
const SUCCESS_MS = 8000;

const needsPassword = (job: ArchiveJob) =>
  job.error === 'password-required' || job.error === 'wrong-password';
/** Réussi, avec quelque chose à lire. */
const hasRemarks = (job: ArchiveJob) => job.skippedCount > 0 || job.originalsTrashed === false;

function outcome(t: TFunction, job: ArchiveJob): string {
  if (job.state === 'failed') {
    const nothing = t(`drive.jobs.nothing.${job.kind}`);
    // Le ZIP n'est un conseil que pour qui veut protéger.
    const reason =
      job.kind === 'unprotect' && job.error === 'signed-document'
        ? t('drive.unprotect.signed')
        : job.kind === 'copy' &&
            (job.error === 'archive-too-large' || job.error === 'file-too-large')
          ? t(`drive.jobs.copyError.${job.error}`)
          : t(`drive.jobs.error.${job.error ?? 'failed'}`);
    return `${nothing} ${reason}`;
  }
  const ready = t(`drive.jobs.done.${job.kind}`, { name: job.name });
  if (job.originalsTrashed !== true) return ready;
  return `${ready} ${t(job.kind === 'protect' ? 'drive.jobs.trashedOne' : 'drive.jobs.trashed')}`;
}

export function ArchiveJobsPanel() {
  const { t } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const refresh = useRefreshDrive();
  const show = useShowArchiveJob();
  const jobs = useArchiveJobs();
  const [asking, setAsking] = useState<ArchiveJob | null>(null);
  /** Arrêt demandé, pas encore confirmé. */
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  /** Partis de la liste sans que cette page ait vu leur fin. */
  const [lost, setLost] = useState<readonly ArchiveJob[]>([]);
  const states = useRef(new Map<string, ArchiveJob>());

  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  const dismissLater = useEffectEvent((job: ArchiveJob) => {
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      // Jamais sous le focus ou le pointeur de quelqu'un.
      const row = document.getElementById(rowId(job));
      if (row?.matches(':hover') === true || row?.contains(document.activeElement) === true) {
        dismissLater(job);
      } else void close(job);
    }, SUCCESS_MS);
    timers.current.add(timer);
  });
  const ended = useEffectEvent((job: ArchiveJob) => {
    if (job.state === 'cancelled') {
      announce(t('drive.jobs.cancelled'));
      return;
    }
    if (needsPassword(job)) {
      // Demandé dans la foulée, sauf si un autre dialogue est ouvert : la ligne le propose alors.
      if (document.querySelector('dialog[open]') === null) setAsking(job);
      return;
    }
    announce(outcome(t, job));
    // Introuvable : un accès a pu être retiré, ce qui est affiché date.
    if (job.state === 'done' || job.error === 'not-found') void refresh();
  });
  // `core` a redémarré, ou un autre onglet l'a fermé une fois fini : on ne sait pas lequel des deux.
  const vanished = useEffectEvent((job: ArchiveJob) => {
    setLost((all) => [job, ...all]);
    announce(t('drive.jobs.lost', { name: job.name }));
    void refresh();
  });
  useEffect(() => {
    if (jobs === undefined) return;
    const listed = new Set(jobs.map((job) => job.jobId));
    for (const [jobId, job] of states.current) {
      if (listed.has(jobId)) continue;
      states.current.delete(jobId);
      if (isOpenJob(job)) vanished(job);
    }
    for (const job of jobs) {
      const before = states.current.get(job.jobId);
      states.current.set(job.jobId, job);
      if (before !== undefined && isOpenJob(before) && !isOpenJob(job)) ended(job);
      // Aussi pour un succès d'avant cette page : il a été vu, il s'en va.
      if (job.state === 'done' && before?.state !== 'done' && !hasRemarks(job)) dismissLater(job);
    }
  }, [jobs]);

  useEffect(() => {
    const all = timers.current;
    const known = states.current;
    return () => {
      for (const timer of all) clearTimeout(timer);
      known.clear();
    };
  }, []);

  async function cancel(job: ArchiveJob): Promise<void> {
    setStopping((ids) => new Set(ids).add(job.jobId));
    try {
      // La fin se lit dans la liste : le travail a pu réussir juste avant.
      await show.update(await api.cancelDriveArchiveJob(job.jobId));
    } catch {
      setStopping((ids) => new Set([...ids].filter((id) => id !== job.jobId)));
    }
    await show.reload();
  }

  async function close(job: ArchiveJob): Promise<void> {
    await show.remove(job.jobId);
    try {
      await api.dismissDriveArchiveJob(job.jobId);
    } catch {
      // Déjà parti, ou serveur injoignable : la liste dira ce qu'il en est.
    }
    await show.reload();
  }

  const shown = (jobs ?? []).filter((job) => job.state !== 'cancelled');
  const focusTitle = () => document.querySelector<HTMLElement>('h1')?.focus();
  return (
    <>
      {shown.length + lost.length > 0 && (
        <section aria-label={t('drive.jobs.title')}>
          <ul className="flex flex-col gap-2">
            {lost.map((job) => (
              <li key={job.jobId} className={ROW}>
                <p className="min-w-0 flex-1 py-2 [overflow-wrap:anywhere]">
                  {t('drive.jobs.lost', { name: job.name })}
                </p>
                <CloseButton
                  name={job.name}
                  onClick={() => {
                    setLost((all) => all.filter((j) => j !== job));
                    focusTitle();
                  }}
                />
              </li>
            ))}
            {shown.map((job) => (
              <JobRow
                key={job.jobId}
                job={job}
                stopping={stopping.has(job.jobId)}
                onCancel={() => {
                  void cancel(job);
                  focusTitle();
                }}
                onClose={() => {
                  void close(job);
                  focusTitle();
                }}
                onPassword={() => {
                  setAsking(job);
                }}
              />
            ))}
          </ul>
        </section>
      )}
      {asking !== null && (
        <OpenPasswordDialog
          key={asking.jobId}
          kind={asking.kind === 'unprotect' ? 'document' : 'archive'}
          name={asking.sourceName ?? asking.name}
          refused={asking.error === 'wrong-password'}
          returnFocusTo={() => document.querySelector<HTMLElement>('h1')}
          onClose={() => {
            setAsking(null);
          }}
          onSubmit={async (password) => {
            const nodeId = asking.sourceId ?? '';
            const job = await (asking.kind === 'unprotect'
              ? api.startDriveUnprotection({ nodeId, name: asking.name, password })
              : api.startDriveExtraction(nodeId, password));
            await close(asking);
            await show.add(job);
            announce(t(`drive.jobs.${job.kind}`, { name: job.name }));
            setAsking(null);
          }}
        />
      )}
    </>
  );
}

const ROW = 'flex items-start gap-2 rounded-md border border-border bg-surface py-2 ps-4 pe-2';
const rowId = (job: ArchiveJob) => `archive-job-${job.jobId}`;

function CloseButton({ name, onClick }: { name: string; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-bg pointer-coarse:size-11"
      onClick={onClick}
    >
      <Icon name="close" />
      <VisuallyHidden>{t('drive.jobs.closeNamed', { name })}</VisuallyHidden>
    </button>
  );
}

function JobRow({
  job,
  stopping,
  onCancel,
  onClose,
  onPassword,
}: {
  job: ArchiveJob;
  stopping: boolean;
  onCancel: () => void;
  onClose: () => void;
  onPassword: () => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const open = isOpenJob(job);
  const share = Math.min(job.doneBytes / Math.max(job.totalBytes, 1), 1);
  const more = job.skippedCount - Math.min(job.skipped.length, NAMED);
  return (
    <li id={rowId(job)} className={ROW}>
      <div className="flex min-w-0 flex-1 flex-col gap-2 py-2">
        <p
          id={id}
          className={
            job.state === 'failed'
              ? 'text-danger-text [overflow-wrap:anywhere]'
              : '[overflow-wrap:anywhere]'
          }
        >
          {open
            ? t(`drive.jobs.${job.kind}`, { name: job.name })
            : needsPassword(job)
              ? t(
                  job.kind === 'unprotect'
                    ? 'drive.unprotect.wrongNamed'
                    : 'drive.jobs.password.needed',
                  { name: job.sourceName ?? job.name },
                )
              : outcome(t, job)}
        </p>
        {open && (
          <>
            <Progress
              labelledBy={id}
              {...(job.state === 'running' && job.totalBytes > 0 ? { value: share } : {})}
            />
            <span className="text-sm text-muted">
              {stopping
                ? t('drive.jobs.cancelling')
                : job.state === 'queued'
                  ? t('drive.jobs.queued')
                  : job.totalBytes === 0
                    ? t('drive.jobs.preparing')
                    : formatPercent(share, i18n.language)}
            </span>
          </>
        )}
        {job.state === 'done' && job.skippedCount > 0 && (
          <div className="text-sm">
            <p id={`${id}-skipped`} className="font-medium">
              {t('drive.jobs.skipped', { count: job.skippedCount })}
            </p>
            <ul aria-labelledby={`${id}-skipped`} className="text-muted [overflow-wrap:anywhere]">
              {job.skipped.slice(0, NAMED).map(({ path, reason }, i) => (
                // Deux longs chemins peuvent avoir la même fin : la liste, elle, ne change plus.
                <li key={i}>
                  {t('drive.jobs.skippedItem', { path, reason: t(`drive.jobs.reason.${reason}`) })}
                </li>
              ))}
              {more > 0 && <li>{t('drive.jobs.more', { count: more })}</li>}
            </ul>
          </div>
        )}
        {job.originalsTrashed === false && job.state === 'done' && (
          <p className="text-sm">
            {t(job.kind === 'protect' ? 'drive.jobs.originalKept' : 'drive.jobs.originalsKept')}
          </p>
        )}
        {needsPassword(job) && (
          <Button variant="secondary" className="self-start" onClick={onPassword}>
            {t('drive.jobs.password.enter')}
          </Button>
        )}
        {job.kind === 'copy' && job.state === 'done' && (
          <Link to="/drive" className="self-start text-accent underline">
            {t('drive.jobs.openRoot')}
          </Link>
        )}
        {job.kind === 'extract' && job.resultId !== null && (
          <Link
            to="/drive/$folderId"
            params={{ folderId: job.resultId }}
            aria-label={t('drive.jobs.openFolderNamed', { name: job.name })}
            className="self-start text-accent underline"
          >
            {t('drive.jobs.openFolder')}
          </Link>
        )}
      </div>
      {!open ? (
        <CloseButton name={job.name} onClick={onClose} />
      ) : (
        !stopping && (
          <Button
            variant="secondary"
            aria-label={t('drive.jobs.cancelNamed', { name: job.name })}
            onClick={onCancel}
          >
            {t('common.dialog.cancel')}
          </Button>
        )
      )}
    </li>
  );
}
