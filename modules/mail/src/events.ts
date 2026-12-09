// Événements publiés par le module mail (outbox, D-31) : identifiants seulement (T15).
import { z } from 'zod';

/** Compte Stalwart prêt : créé, agenda et carnet par défaut présents. */
export const ACCOUNT_PROVISIONED = 'mail.account.provisioned';

export const accountProvisionedSchema = z.object({ userId: z.uuid() }).strict();
export type AccountProvisioned = z.infer<typeof accountProvisionedSchema>;
