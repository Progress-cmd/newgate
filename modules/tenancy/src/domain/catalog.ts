// Catalogue des offres (D-32). Le code teste un droit d'usage, jamais le nom d'une offre (D-21).
// Valeurs provisoires, à valider avec l'agent produit avant toute ouverture publique.
import { z } from 'zod';

export const TENANT_KINDS = ['personal', 'organization'] as const;
export type TenantKind = (typeof TENANT_KINDS)[number];

export const PLAN_IDS = ['free', 'pro', 'business'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export interface Entitlements {
  storageGb: number;
  /** Taille maximale d'un fichier téléversé, en Mio (D-47). */
  maxFileSizeMb: number;
  /** Volume envoyé par personne et par 24 h, en Gio, extractions et enregistrements Office compris (D-119). */
  uploadGbPerDay: number;
  /** Dossiers et fichiers de l'organisation, corbeille comprise (D-119). */
  maxNodes: number;
  maxMembers: number;
  /** Destinataires par jour et par utilisateur (D-78) ; 0 interdit l'envoi. */
  mailSendPerDay: number;
  /** Taille maximale d'un message envoyé, encodé, en Mio (D-78). */
  mailMaxMessageMb: number;
  /** Adresses qu'une personne peut créer elle-même (D-105). */
  mailMaxAddresses: number;
  /** Anciens messages qu'une personne peut importer en tout, en Mio (D-106). */
  mailImportMb: number;
  /** Place d'une boîte, agendas et contacts compris, en Go de mille Mo, comme affichée (D-120). */
  mailboxGb: number;
  customDomain: boolean;
  ssoSaml: boolean;
  meetMaxParticipants: number;
  aiRequestsPerMonth: number;
  retentionDays: number;
}

/** Ce que le serveur de mail accepte (plan Stalwart) : aucun droit d'usage ne va au-delà. */
export const MAIL_MAX_MESSAGE_MB = 50;

export const PLANS: Readonly<Record<PlanId, Readonly<Entitlements>>> = {
  free: {
    storageGb: 5,
    maxFileSizeMb: 250,
    uploadGbPerDay: 10,
    maxNodes: 20_000,
    maxMembers: 1,
    mailSendPerDay: 50,
    mailMaxMessageMb: 10,
    mailMaxAddresses: 10,
    mailImportMb: 1024,
    mailboxGb: 2,
    customDomain: false,
    ssoSaml: false,
    meetMaxParticipants: 4,
    aiRequestsPerMonth: 20,
    retentionDays: 30,
  },
  pro: {
    storageGb: 100,
    maxFileSizeMb: 10240,
    uploadGbPerDay: 200,
    maxNodes: 500_000,
    maxMembers: 50,
    mailSendPerDay: 1000,
    mailMaxMessageMb: 25,
    mailMaxAddresses: 10,
    mailImportMb: 10240,
    mailboxGb: 25,
    customDomain: true,
    ssoSaml: false,
    meetMaxParticipants: 50,
    aiRequestsPerMonth: 1000,
    retentionDays: 365,
  },
  business: {
    storageGb: 1000,
    maxFileSizeMb: 20480,
    uploadGbPerDay: 500,
    maxNodes: 5_000_000,
    maxMembers: 1000,
    mailSendPerDay: 5000,
    mailMaxMessageMb: MAIL_MAX_MESSAGE_MB,
    mailMaxAddresses: 10,
    mailImportMb: 51200,
    mailboxGb: 50,
    customDomain: true,
    ssoSaml: true,
    meetMaxParticipants: 100,
    aiRequestsPerMonth: 10000,
    retentionDays: 3650,
  },
};

export const tenantKindSchema = z.enum(TENANT_KINDS);
export const planIdSchema = z.enum(PLAN_IDS);
