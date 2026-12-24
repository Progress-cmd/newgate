// Compressions et extractions en cours (D-113) : avancement, annulation, et ce qu'il faut en dire à la fin.
import { Button, Icon, Progress, useAnnounce, VisuallyHidden } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import type { TFunction } from 'i18next';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ArchiveJob } from '../../lib/api.ts';
import { formatPercent } from '../../lib/format.ts';
import { useServices } from '../../lib/services.ts';
import { ArchivePasswordDialog } from './archive-dialogs.tsx';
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
    return `${nothing} ${t(`drive.jobs.error.${job.error ?? 'failed'}`)}`;
  }
  const ready = t(`drive.jobs.done.${job.kind}`, { name: job.name });
  return job.originalsTrashed === true ? `${ready} ${t('drive.jobs.trashed')}` : ready;
}

export function ArchiveJobsPanel() {
  const { t } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const refresh = useRefreshDrive();
  const show = useShowArchiveJob();
  const jobs = useArchiveJobs();
  const [asking, setAsking] = useState<ArchiveJob | null>(null);
  const states = useRef(new Map<string, ArchiveJob['state']>());

  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  const dismiss = useEffectEvent((job: ArchiveJob) => void close(job));
  const ended = useEffectEvent((job: ArchiveJob) => {
    if (job.state === 'cancelled') return;
    if (needsPassword(job)) {
      // Demandé dans la foulée, sauf si un autre dialogue est ouvert : la ligne le propose alors.
      if (document.querySelector('dialog[open]') === null) setAsking(job);
      return;
    }
    announce(outcome(t, job));
    if (job.state === 'done') {
      void refresh();
    }
  });
  useEffect(() => {
    if (jobs === undefined) return;
    for (const job of jobs) {
      const before = states.current.get(job.jobId);
      states.current.set(job.jobId, job.state);
      const wasOpen = before === 'queued' || before === 'running';
      if (wasOpen && !isOpenJob(job)) ended(job);
      // Aussi pour un succès d'avant cette page : il a été vu, il s'en va.
      if (job.state === 'done' && before !== 'done' && !hasRemarks(job)) {
        timers.current.add(
          setTimeout(() => {
            dismiss(job);
          }, SUCCESS_MS),
        );
      }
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

  async function close(job: ArchiveJob): Promise<void> {
    if (isOpenJob(job)) announce(t('drive.jobs.cancelled'));
    await show.remove(job.jobId);
    try {
      await api.dismissDriveArchiveJob(job.jobId);
    } catch {
      // Déjà parti, ou serveur injoignable : la liste dira ce qu'il en est.
    }
    await show.reload();
  }

  const shown = (jobs ?? []).filter((job) => job.state !== 'cancelled');
  return (
    <>
      {shown.length > 0 && (
        <section aria-label={t('drive.jobs.title')}>
          <ul className="flex flex-col gap-2">
            {shown.map((job) => (
              <JobRow
                key={job.jobId}
                job={job}
                onClose={() => {
                  void close(job);
                  document.querySelector<HTMLElement>('h1')?.focus();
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
        <ArchivePasswordDialog
          key={asking.jobId}
          name={asking.sourceName ?? asking.name}
          refused={asking.error === 'wrong-password'}
          returnFocusTo={() => document.querySelector<HTMLElement>('h1')}
          onClose={() => {
            setAsking(null);
          }}
          onSubmit={async (password) => {
            const job = await api.startDriveExtraction(asking.sourceId ?? '', password);
            await close(asking);
            await show.add(job);
            announce(t('drive.jobs.extract', { name: job.name }));
            setAsking(null);
          }}
        />
      )}
    </>
  );
}

function JobRow({
  job,
  onClose,
  onPassword,
}: {
  job: ArchiveJob;
  onClose: () => void;
  onPassword: () => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const open = isOpenJob(job);
  const share = Math.min(job.doneBytes / Math.max(job.totalBytes, 1), 1);
  const more = job.skippedCount - Math.min(job.skipped.length, NAMED);
  return (
    <li className="flex items-start gap-2 rounded-md border border-border bg-surface py-2 ps-4 pe-2">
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
              ? t('drive.jobs.password.needed', { name: job.sourceName ?? job.name })
              : outcome(t, job)}
        </p>
        {open && (
          <>
            <Progress
              labelledBy={id}
              {...(job.state === 'running' && job.totalBytes > 0 ? { value: share } : {})}
            />
            <span className="text-sm text-muted">
              {job.state === 'queued'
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
              {job.skipped.slice(0, NAMED).map(({ path, reason }) => (
                <li key={path}>
                  {t('drive.jobs.skippedItem', { path, reason: t(`drive.jobs.reason.${reason}`) })}
                </li>
              ))}
              {more > 0 && <li>{t('drive.jobs.more', { count: more })}</li>}
            </ul>
          </div>
        )}
        {job.originalsTrashed === false && job.state === 'done' && (
          <p className="text-sm">{t('drive.jobs.originalsKept')}</p>
        )}
        {needsPassword(job) && (
          <Button variant="secondary" className="self-start" onClick={onPassword}>
            {t('drive.jobs.password.enter')}
          </Button>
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
      {open ? (
        <Button
          variant="secondary"
          aria-label={t('drive.jobs.cancelNamed', { name: job.name })}
          onClick={onClose}
        >
          {t('common.dialog.cancel')}
        </Button>
      ) : (
        <button
          type="button"
          className="grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-bg pointer-coarse:size-11"
          onClick={onClose}
        >
          <Icon name="close" />
          <VisuallyHidden>{t('drive.jobs.closeNamed', { name: job.name })}</VisuallyHidden>
        </button>
      )}
    </li>
  );
}
