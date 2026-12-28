// Ce qu'ont en commun les routes d'édition : le fichier vient de l'adresse, et la page survit à la session de l'appli.
import { useParams } from '@tanstack/react-router';
import { Fragment, type ReactNode, useState } from 'react';
import { useSession } from '../../lib/services.ts';
import { RequireSession } from '../../shell/require-session.tsx';

export function EditedFile({ children }: { children: (fileId: string) => ReactNode }) {
  const params: unknown = useParams({ strict: false });
  const fileId = (params as { fileId?: string }).fileId ?? '';
  const session = useSession();
  // Une fois entré, l'éditeur reste : la fin de la session de l'appli ne doit pas retirer un document
  // ouvert, avec le texte qui n'est peut-être pas enregistré. La page gère elle-même cette fin.
  const [entered, setEntered] = useState(false);
  if (session.status === 'authenticated' && !entered) setEntered(true);
  if (!entered) return <RequireSession>{() => null}</RequireSession>;
  return <Fragment key={fileId}>{children(fileId)}</Fragment>;
}
