// Pages de l'appli Mail, chargées à la demande par le routeur.
import { useLocation, useNavigate, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import type { MailAddress } from '../../lib/api.ts';
import { RequireSession } from '../../shell/require-session.tsx';
import { AddressesContent } from './addresses-page.tsx';
import { Composer } from './composer.tsx';
import { ImportContent } from './import-page.tsx';
import { MailPage } from './mail-page.tsx';
import type { ComposeSearch } from './search.ts';

export function MailBrowserPage() {
  return <RequireSession>{(user) => <MailPage user={user} />}</RequireSession>;
}

export function AddressesPage() {
  return <RequireSession>{(user) => <AddressesContent user={user} />}</RequireSession>;
}

export function ImportPage() {
  return <RequireSession>{(user) => <ImportContent user={user} />}</RequireSession>;
}

/** Destinataires laissés par Contacts dans l'état de l'historique. */
function recipientsOf(state: unknown): MailAddress[] {
  const to = (state as { mailTo?: unknown } | null)?.mailTo;
  if (!Array.isArray(to)) return [];
  return (to as ({ name?: unknown; email?: unknown } | null)[]).flatMap((one) =>
    typeof one?.name === 'string' && typeof one.email === 'string'
      ? [{ name: one.name, email: one.email }]
      : [],
  );
}

export function ComposePage() {
  // Le routeur importe ce fichier : son type y est circulaire (any), d'où la lecture par unknown.
  const raw: unknown = useSearch({ strict: false });
  const search = raw as ComposeSearch;
  const navigate = useNavigate();
  const location = useLocation() as unknown as { state: unknown };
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
          // « Nouveau message » repart de rien, même avant que l'historique ait suivi.
          to={fresh === 0 ? recipientsOf(location.state) : []}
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
