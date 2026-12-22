// admin events failed : file des échecs de l'outbox (D-91). Connexion avec le rôle relais
// ngr_<module> (NEWGATE_RELAY_DATABASE_URL_<MODULE>) : c'est lui qui lit et modifie les colonnes de
// file. Rien ici n'affiche un contenu d'événement ni un message d'erreur libre : identifiant, tenant,
// type, tentatives, date et nom de l'erreur seulement.
import { parseArgs } from 'node:util';
import {
  type FailedEvent,
  createOutboxRelay,
  moduleDatabaseUrls,
  type OutboxRelay,
} from '@newgate/platform';
import { CORE_MIGRATIONS } from '../modules.ts';
import { AdminError, UsageError } from './errors.ts';

const RELAY_PREFIX = 'NEWGATE_RELAY_DATABASE_URL';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PAGE = 1000;
const DEFAULT_LIMIT = 100;
const MODULES: readonly string[] = CORE_MIGRATIONS.map((m) => m.module);

interface Parsed {
  action: 'list' | 'retry' | 'discard';
  ids: string[];
  module: string | undefined;
  limit: number;
  all: boolean;
  confirm: boolean;
}

function parse(args: readonly string[]): Parsed {
  const [group, action, ...rest] = args;
  if (group !== 'failed' || (action !== 'list' && action !== 'retry' && action !== 'discard')) {
    throw new UsageError('events failed list|retry|discard attendu');
  }
  let values: { module?: string; limit?: string; all?: boolean; confirm?: boolean };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: rest,
      options: {
        module: { type: 'string' },
        limit: { type: 'string' },
        all: { type: 'boolean' },
        confirm: { type: 'boolean' },
      },
      strict: true,
      allowPositionals: true,
    }));
  } catch {
    throw new UsageError('options attendues : --module, --limit, --all, --confirm');
  }
  const limit = values.limit === undefined ? DEFAULT_LIMIT : Number(values.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > PAGE) {
    throw new UsageError(`--limit attendu entre 1 et ${String(PAGE)}`);
  }
  if (action === 'list' && (positionals.length > 0 || values.all === true)) {
    throw new UsageError('events failed list n’accepte ni identifiant ni --all');
  }
  if (action !== 'list') {
    if (values.all === true && action === 'discard') {
      throw new UsageError('events failed discard : identifiants attendus, pas --all');
    }
    if (values.all === true && values.module === undefined) {
      throw new UsageError('events failed retry --all demande --module <m>');
    }
    if (values.all === true ? positionals.length > 0 : positionals.length === 0) {
      throw new UsageError('identifiants <id…> ou --all attendus');
    }
    if (!positionals.every((id) => UUID.test(id))) throw new UsageError('identifiant invalide');
  }
  return {
    action,
    ids: positionals,
    module: values.module,
    limit,
    all: values.all === true,
    confirm: values.confirm === true,
  };
}

/** Modules visés et URL de leur relais ; une variable absente ou mal formée est nommée (ConfigError). */
export function relayUrlsOf(
  module: string | undefined,
  env: Record<string, string | undefined>,
): Record<string, string> {
  if (module !== undefined) {
    if (!MODULES.includes(module)) throw new AdminError(`module inconnu : ${module}`);
    return moduleDatabaseUrls(env, [module], RELAY_PREFIX);
  }
  const present = MODULES.filter((m) => env[`${RELAY_PREFIX}_${m.toUpperCase()}`] !== undefined);
  if (present.length === 0) {
    throw new AdminError(`aucune variable ${RELAY_PREFIX}_<MODULE> définie`);
  }
  return moduleDatabaseUrls(env, present, RELAY_PREFIX);
}

const line = (action: string, module: string, e: FailedEvent): string =>
  JSON.stringify({
    action,
    module,
    id: e.id,
    tenantId: e.tenantId,
    type: e.type,
    attempts: e.attempts,
    failedAt: e.failedAt,
    lastError: e.lastError,
  });

/** Commande `events failed …` ; codes : 0 réussite, 1 erreur ou identifiant introuvable. */
export async function runEventsFailed(
  args: readonly string[],
  env: Record<string, string | undefined>,
  io: { out: (line: string) => void; err: (line: string) => void },
): Promise<number> {
  const p = parse(args);
  if (p.action === 'discard' && !p.confirm) {
    throw new UsageError('events failed discard supprime pour de bon : ajouter --confirm');
  }
  const urls = relayUrlsOf(p.module, env);
  const relays = new Map<string, OutboxRelay>();
  try {
    for (const [module, connectionString] of Object.entries(urls)) {
      relays.set(module, createOutboxRelay({ module, connectionString }));
    }
    if (p.action === 'list') {
      let shown = 0;
      for (const [module, relay] of relays) {
        for (const e of await relay.listFailed(p.limit)) {
          io.out(JSON.stringify({ module, ...e }));
          shown++;
        }
      }
      io.err(`${String(shown)} événement(s) dans la file des échecs`);
      return 0;
    }
    const wanted = new Set(p.ids);
    const act = (relay: OutboxRelay, ids: string[]) =>
      p.action === 'retry' ? relay.retryFailed(ids) : relay.discardFailed(ids);
    const report = (module: string, count: number): void => {
      io.err(
        `${module} : ${String(count)} événement(s) ${p.action === 'retry' ? 'remis en circulation' : 'supprimés'}`,
      );
    };
    for (const [module, relay] of relays) {
      if (p.all) {
        // Un lot à la fois : ce qu'on remet sort de la file, le lot suivant avance.
        for (;;) {
          const batch = await relay.listFailed(PAGE);
          if (batch.length === 0) break;
          const count = await act(
            relay,
            batch.map((e) => e.id),
          );
          for (const e of batch) io.out(line(p.action, module, e));
          report(module, count);
          if (count === 0) break; // plus rien de traitable (course) : pas de boucle sans fin
        }
        continue;
      }
      // Par identifiant : retrouvés en SQL, sans passer par une page de la file.
      const found = await relay.findFailed([...wanted]);
      if (found.length === 0) continue;
      const count = await act(
        relay,
        found.map((e) => e.id),
      );
      for (const e of found) {
        wanted.delete(e.id);
        io.out(line(p.action, module, e));
      }
      report(module, count);
    }
    for (const id of wanted) io.err(`${id} : introuvable dans la file des échecs`);
    return wanted.size > 0 ? 1 : 0;
  } finally {
    await Promise.all([...relays.values()].map((r) => r.close()));
  }
}
