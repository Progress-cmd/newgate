// Éléments communs aux écrans du mail : titre qui prend le focus, chargement, message de passage.
import { Spinner } from '@newgate/ui';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

/** Rien n'a le focus : l'élément qui le portait a disparu avec l'écran précédent. */
export const focusIsLost = () =>
  document.activeElement === null || document.activeElement === document.body;

/** Titre de l'écran : prend le focus à l'ouverture, une fois son texte connu (`ready`). */
export function PageHeading({
  ready = true,
  level = 1,
  children,
}: {
  ready?: boolean | undefined;
  /** 2 : la liste, à côté du message ouvert. */
  level?: 1 | 2;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (ready && focusIsLost()) heading.current?.focus();
  }, [ready]);
  const Title = level === 1 ? 'h1' : 'h2';
  return (
    <Title
      ref={heading}
      tabIndex={-1}
      className="min-w-0 text-xl font-semibold outline-none [overflow-wrap:anywhere]"
    >
      {children}
    </Title>
  );
}

/** Chargement ; hors ligne, la requête attend la connexion : le dire plutôt que tourner sans fin. */
export function Loading({ queries }: { queries: readonly { fetchStatus: string }[] }) {
  const { t } = useTranslation();
  return queries.some((q) => q.fetchStatus === 'paused') ? (
    <p className="text-muted">{t('mail.unavailableOffline')}</p>
  ) : (
    <Spinner label={t('app.loading')} />
  );
}

const NOTICE = ['mail', 'notice'];

/** Confirmation à montrer sur l'écran suivant (déjà annoncée aux lecteurs d'écran). */
export function useLeaveNotice(): (text: string) => void {
  const client = useQueryClient();
  return (text) => {
    client.setQueryData(NOTICE, text);
  };
}

export function Notice() {
  const client = useQueryClient();
  const [text] = useState(() => client.getQueryData<string>(NOTICE));
  useEffect(() => {
    client.removeQueries({ queryKey: NOTICE });
  }, [client]);
  if (text === undefined) return null;
  return <p className="rounded-md border border-border bg-surface px-4 py-3">{text}</p>;
}
