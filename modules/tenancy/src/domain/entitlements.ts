import { z } from 'zod';
import {
  MAIL_MAX_MESSAGE_MB,
  PLANS,
  type Entitlements,
  type PlanId,
  type TenantKind,
} from './catalog.ts';

const count = z.number().int().nonnegative();

/** Droits d'usage complets (contrat de l'API : réponse de GET /api/v1/me). */
export const entitlementsSchema = z.object({
  storageGb: count,
  maxFileSizeMb: count,
  uploadGbPerDay: count,
  maxNodes: count,
  maxMembers: count,
  mailSendPerDay: count,
  mailMaxMessageMb: count.max(MAIL_MAX_MESSAGE_MB),
  mailMaxAddresses: count,
  mailImportMb: count,
  mailboxGb: count,
  customDomain: z.boolean(),
  ssoSaml: z.boolean(),
  meetMaxParticipants: count,
  aiRequestsPerMonth: count,
  retentionDays: count,
}) satisfies z.ZodType<Entitlements>;

/** Dérogations aux droits d'une offre : clés connues uniquement, entiers positifs ou booléens. */
export const entitlementOverridesSchema = entitlementsSchema.partial().strict();

export type EntitlementOverrides = z.infer<typeof entitlementOverridesSchema>;

/** Droits effectifs d'un tenant : offre, puis dérogations ; un tenant personnel a un seul membre. */
export function resolveEntitlements(input: {
  kind: TenantKind;
  planId: PlanId;
  overrides: EntitlementOverrides;
}): Entitlements {
  const defined = Object.entries(input.overrides).filter(([, value]) => value !== undefined);
  const resolved: Entitlements = { ...PLANS[input.planId], ...Object.fromEntries(defined) };
  if (input.kind === 'personal') resolved.maxMembers = Math.min(resolved.maxMembers, 1);
  return resolved;
}

/** Place d'une boîte en octets (D-120). */
export const mailboxBytes = ({ mailboxGb }: Pick<Entitlements, 'mailboxGb'>): number =>
  mailboxGb * 1_000_000_000;
