import { Button, Dialog } from '@newgate/ui';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type MailMessage } from '../../lib/api.ts';
import { formatBytes } from '../../lib/format.ts';
import { useServices } from '../../lib/services.ts';
import { useContentUrl } from './content-url.ts';

type Part = MailMessage['attachments'][number];

/** Fichier que l'agenda sait lire comme une invitation (D-110). */
export const isInvitation = (part: Part) =>
  ['text/calendar', 'application/ics'].includes(part.type.toLowerCase());

/** Pièces jointes d'un message reçu : téléchargement, et aperçu des images. */
export function Attachments({
  message,
  onError,
}: {
  message: MailMessage;
  onError: (error: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const contentUrl = useContentUrl();
  const headingId = useId();
  const [preview, setPreview] = useState<{ name: string; url: string } | null>(null);
  const nameOf = (part: Part) => {
    if (part.name !== '') return part.name;
    return t(isInvitation(part) ? 'mail.invitation.file' : 'mail.message.attachment');
  };
  if (message.attachments.length === 0) return null;

  /** Adresse fraîche d'une pièce : celles reçues à l'ouverture expirent en 5 minutes. */
  const open = async (index: number, key: 'url' | 'previewUrl', then: (url: string) => void) => {
    try {
      const url = contentUrl((await api.getMessage(message.id)).attachments[index]?.[key]);
      if (url === null) throw new ApiError(404, '/problems/not-found');
      then(url);
    } catch (error) {
      onError(error);
    }
  };
  const download = (url: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.rel = 'noopener noreferrer';
    document.body.append(link);
    link.click();
    link.remove();
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className="font-semibold">
        {t('mail.message.attachments')}
      </h2>
      <ul
        aria-labelledby={headingId}
        className="flex flex-col divide-y divide-border rounded-md border border-border"
      >
        {message.attachments.map((part, i) => (
          <li key={i} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <bdi>{nameOf(part)}</bdi>{' '}
              <span className="text-sm text-muted">{formatBytes(part.size, i18n.language)}</span>
            </span>
            <span className="flex flex-wrap gap-2">
              {part.previewUrl !== null && (
                <Button
                  variant="secondary"
                  aria-label={t('mail.message.previewNamed', { name: nameOf(part) })}
                  onClick={() =>
                    void open(i, 'previewUrl', (url) => {
                      setPreview({ name: nameOf(part), url });
                    })
                  }
                >
                  {t('mail.message.preview')}
                </Button>
              )}
              <Button
                variant="secondary"
                aria-label={t('mail.message.downloadNamed', { name: nameOf(part) })}
                onClick={() => void open(i, 'url', download)}
              >
                {t('mail.message.download')}
              </Button>
            </span>
          </li>
        ))}
      </ul>
      {preview !== null && (
        <Dialog
          open
          title={preview.name}
          className="w-[min(60rem,calc(100vw-2rem))]"
          onClose={() => {
            setPreview(null);
          }}
        >
          <iframe
            title={t('mail.message.previewNamed', { name: preview.name })}
            src={preview.url}
            sandbox=""
            referrerPolicy="no-referrer"
            className="h-[60vh] w-full rounded-md border border-border bg-white"
          />
          <Button
            variant="secondary"
            className="self-end"
            data-autofocus=""
            onClick={() => {
              setPreview(null);
            }}
          >
            {t('mail.actions.close')}
          </Button>
        </Dialog>
      )}
    </section>
  );
}
