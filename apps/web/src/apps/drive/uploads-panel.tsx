import { Progress } from '@newgate/ui';
import { useId, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import type { UploadEntry } from '../../lib/upload.ts';
import { formatPercent } from '../../lib/format.ts';

/** File des téléversements : barres nommées et statut en texte ; ne prend jamais le focus. */
export function UploadsPanel() {
  const { t } = useTranslation();
  const { uploads } = useServices();
  const entries = useSyncExternalStore(uploads.subscribe, uploads.entries);
  if (entries.length === 0) return null;
  // aria-label et non aria-labelledby : Firefox 14x plante sur une <section> nommée par
  // aria-labelledby quand l'arbre d'accessibilité est parcouru (constaté avec axe en E2E).
  return (
    <section aria-label={t('drive.uploads.title')} className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">{t('drive.uploads.title')}</h2>
      <ul className="flex flex-col gap-2">
        {entries.map((entry) => (
          <UploadRow key={entry.id} entry={entry} />
        ))}
      </ul>
    </section>
  );
}

function UploadRow({ entry }: { entry: UploadEntry }) {
  const { t, i18n } = useTranslation();
  const nameId = useId();
  const status =
    entry.status === 'uploading'
      ? t('drive.uploads.uploading', {
          percent: formatPercent(entry.size === 0 ? 1 : entry.loaded / entry.size, i18n.language),
        })
      : entry.status === 'error'
        ? t('drive.uploads.error', { message: problemMessage(t, entry.error) })
        : t(`drive.uploads.${entry.status}`);
  return (
    <li className="flex flex-col gap-1">
      <span id={nameId} className="[overflow-wrap:anywhere]">
        {entry.name}
      </span>
      <Progress
        labelledBy={nameId}
        max={Math.max(entry.size, 1)}
        {...(entry.status === 'queued'
          ? {}
          : { value: Math.min(entry.loaded, Math.max(entry.size, 1)) })}
      />
      <span
        className={entry.status === 'error' ? 'text-sm text-danger-text' : 'text-sm text-muted'}
      >
        {status}
      </span>
    </li>
  );
}
