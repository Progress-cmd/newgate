// Ce que les applis gardent dans l'état de l'historique, et non dans l'adresse de la page. Le paquet est importé
// ici en premier : lue avant lui, cette déclaration serait perdue.
import type {} from '@tanstack/react-router';
import type { SearchState } from './apps/drive/place.ts';
import type { MailView } from './apps/mail/place.ts';

declare module '@tanstack/react-router' {
  interface HistoryState {
    driveSearch?: SearchState;
    mailView?: MailView;
    /** Message ouvert depuis la liste : le fermer revient en arrière, sans allonger l'historique. */
    mailFromList?: boolean;
    /** Destinataires d'un nouveau message, donnés par Contacts : leurs adresses ne passent pas par celle de la page. */
    mailTo?: { name: string; email: string }[];
    /** Fiche ouverte depuis la liste : la fermer revient en arrière, sans allonger l'historique. */
    contactFromList?: boolean;
  }
}
