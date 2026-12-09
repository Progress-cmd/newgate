// Temporal natif s'il existe, sinon le polyfill (D-65), chargé avant les vues de l'agenda. Le
// polyfill n'évalue aucun code (CSP stricte, sans unsafe-eval).
import type { Temporal as TemporalApi } from 'temporal-polyfill';

type Api = typeof TemporalApi;
export type PlainDate = TemporalApi.PlainDate;
export type PlainDateTime = TemporalApi.PlainDateTime;

const native = (globalThis as { Temporal?: Api }).Temporal;
export const Temporal: Api = native ?? (await import('temporal-polyfill')).Temporal;
