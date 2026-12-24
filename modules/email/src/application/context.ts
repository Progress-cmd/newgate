import type { MailContext } from '@newgate/module-mail';
import type { Locale } from '../domain/views.ts';

/** Utilisateur authentifié, et ce que la façade doit savoir de lui. */
export interface EmailContext extends MailContext {
  /** Nom affiché dans `From`. */
  displayName: string;
  locale: Locale;
  /** Droit d'usage `mailMaxMessageMb`, en octets. */
  maxMessageBytes: number;
}
