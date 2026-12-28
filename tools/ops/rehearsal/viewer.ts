// Visionneuse dans la répétition de restauration (D-94, D-95) : ce qui ne dépend pas de Docker.
import { stripVTControlCharacters } from 'node:util';
import { svgImage, twelvePagesPdf } from '../../compat/viewer/build.ts';

/** Déposés avant la sauvegarde. Le préfixe `analyse-` les écarte du contenu effacé exprès (`deleteOneBlob`). */
export const VIEWER_SAMPLES = {
  pdf: { name: 'analyse-apercu.pdf', bytes: twelvePagesPdf() },
  svg: { name: 'analyse-apercu.svg', bytes: svgImage() },
  /** Ni image, ni PDF, ni texte : un octet nul. */
  binary: { name: 'analyse-sans-apercu.bin', bytes: Buffer.from([1, 0, 2, 0xff]) },
} as const;

export interface PathProbe {
  method: 'GET' | 'OPTIONS';
  path: string;
  status: number;
}

/** Chemins envoyés bruts à l'hôte de contenu, sans normalisation du client : seul `/d` atteint `core`. */
export const CONTENT_PROBES: readonly PathProbe[] = [
  { method: 'OPTIONS', path: '/d', status: 204 },
  ...[
    '/',
    '/v',
    '/d/',
    '/D',
    '/V/pdf.html',
    '/api/v1/me',
    '/health/ready',
    '/config.json',
    '/m/../api/v1/me',
    '/m/%2e%2e/api/v1/me',
  ].map((path): PathProbe => ({ method: 'GET', path, status: 404 })),
];

const UNLOGGED_ROUTERS = /^newgate-(content|viewer)@/;
const UNLOGGED_PATHS = /^\/(d$|[vma]\/)/;

interface AccessLine {
  RouterName?: string;
  RequestHost?: string;
  RequestPath?: string;
}

function accessLine(line: string): AccessLine | null {
  if (!line.startsWith('{')) return null;
  try {
    return JSON.parse(line) as AccessLine;
  } catch {
    return null;
  }
}

/**
 * Journal d'accès JSON de Traefik : une demande à Keycloak doit y être (témoin : le journal est actif), et
 * aucune demande routée vers l'aperçu ou le mail. Le chemin fautif n'est pas cité : il peut porter un ticket.
 * Une demande qu'aucun routeur ne prend (404) n'a pas de `RouterName`.
 */
export function accessLogProblems(logs: string, contentHost: string): string[] {
  const lines = logs
    .split('\n')
    .map(accessLine)
    .filter((entry) => entry !== null);
  const problems = lines.some((entry) => entry.RouterName?.startsWith('newgate-auth@'))
    ? []
    : ['témoin absent : aucune demande à Keycloak dans le journal d’accès'];
  for (const { RouterName: router, RequestHost: host, RequestPath: path } of lines) {
    if (router === undefined) continue;
    if (
      UNLOGGED_ROUTERS.test(router) ||
      (host === contentHost && UNLOGGED_PATHS.test(path ?? ''))
    ) {
      problems.push(`demande journalisée sur l’hôte de contenu (${router})`);
    }
  }
  return problems;
}

/**
 * Erreurs de Traefik sur les routeurs de l'aperçu (étiquette refusée, middleware absent). Traefik colore son
 * journal même hors terminal : les couleurs sont retirées avant de chercher.
 */
export const labelErrors = (logs: string): string[] =>
  stripVTControlCharacters(logs)
    .split('\n')
    .filter((line) => / ERR /.test(line) && /newgate-(content|viewer)/.test(line));

/** Un seul Strict-Transport-Security, à la durée de l'instance, sans rien de plus. */
export function hstsProblems(
  what: string,
  rawHeaders: readonly string[],
  seconds: number,
): string[] {
  const values = rawHeaders.filter(
    (_, i) => i % 2 === 1 && rawHeaders[i - 1]?.toLowerCase() === 'strict-transport-security',
  );
  const expected = `max-age=${String(seconds)}`;
  return values.length === 1 && values[0] === expected
    ? []
    : [`${what} : Strict-Transport-Security ${JSON.stringify(values)} au lieu de « ${expected} »`];
}

export interface ContainerState {
  restarts: number;
  startedAt: string;
}

/** Un conteneur redémarré a des compteurs de mémoire remis à zéro : oom_kill seul ne le dit pas. */
export const restartProblems = (before: ContainerState, after: ContainerState): string[] =>
  before.restarts === after.restarts && before.startedAt === after.startedAt
    ? []
    : [
        `redémarré (${String(before.restarts)} puis ${String(after.restarts)} redémarrages, démarré à ${before.startedAt} puis ${after.startedAt})`,
      ];

/** Ticket du fragment `#t=` de l'adresse rendue par `preview` : jamais dans le chemin ni la requête. */
export function ticketOfUrl(url: string): string {
  const ticket = new URLSearchParams(new URL(url).hash.slice(1)).get('t');
  if (ticket === null || ticket === '') throw new Error('adresse d’aperçu sans ticket en fragment');
  return ticket;
}

/** Même tenant, secret changé d'un caractère. */
export const tamperedTicket = (ticket: string): string =>
  `${ticket.slice(0, -1)}${ticket.endsWith('A') ? 'B' : 'A'}`;

/** Secret d'un ticket présenté au nom d'un autre tenant. */
export const foreignTicket = (ticket: string, tenantId: string): string =>
  `${tenantId}.${ticket.slice(ticket.indexOf('.') + 1)}`;
