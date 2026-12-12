// Pages de l'appli Mail, chargées à la demande par le routeur.
import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import { RequireSession } from '../../shell/require-session.tsx';
import { Composer } from './composer.tsx';
import { MessageList } from './message-list.tsx';
import { MessageView } from './message-view.tsx';
import type { ComposeSearch } from './search.ts';

/** Le routeur importe ce fichier : son type y est circulaire (any), d'où la lecture par unknown. */
function useRouteParams() {
  const params: unknown = useParams({ strict: false });
  return params as { mailboxId?: string; messageId?: string };
}

export function MailPage() {
  const { mailboxId } = useRouteParams();
  return (
    <RequireSession>
      {(user) => (
        <MessageList
          key={mailboxId ?? ''}
          user={user}
          {...(mailboxId === undefined ? {} : { mailboxId })}
        />
      )}
    </RequireSession>
  );
}

export function MessagePage() {
  const { mailboxId = '', messageId = '' } = useRouteParams();
  return (
    <RequireSession>
      {(user) => (
        <MessageView key={messageId} user={user} mailboxId={mailboxId} messageId={messageId} />
      )}
    </RequireSession>
  );
}

export function ComposePage() {
  const raw: unknown = useSearch({ strict: false });
  const search = raw as ComposeSearch;
  const navigate = useNavigate();
  // L'URL suit le brouillon enregistré (un rechargement le retrouve) sans repartir d'un formulaire
  // neuf : la même rédaction garde sa clé tant que l'URL porte un de ses propres brouillons.
  const [session, setSession] = useState<{ key: string; drafts: string[] } | null>(null);
  const own = session !== null && session.drafts.includes(search.draft ?? '');
  // « Nouveau message » demandé depuis une rédaction : l'URL peut rester la même, pas la clé.
  const [fresh, setFresh] = useState(0);
  const key = own ? session.key : `${String(fresh)} ${JSON.stringify(search)}`;
  const followDraft = (draft: string) => {
    setSession((s) => ({ key, drafts: [...(s?.key === key ? s.drafts : []), draft] }));
    void navigate({ to: '/mail/compose', search: { draft }, replace: true, ignoreBlocker: true });
  };
  return (
    <RequireSession>
      {(user) => (
        <Composer
          key={key}
          user={user}
          initial={search}
          onDraftSaved={followDraft}
          onNew={() => {
            setFresh((n) => n + 1);
            // La rédaction a déjà donné son accord.
            void navigate({ to: '/mail/compose', ignoreBlocker: true });
          }}
        />
      )}
    </RequireSession>
  );
}
