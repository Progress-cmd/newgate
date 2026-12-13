import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedNetwork } from 'testcontainers';
import { CONTAINER_QUOTA } from './quota.ts';

export interface TestPostgres {
  /** URL du rôle d'administration (superutilisateur du conteneur). */
  adminUrl: string;
  /** URL de connexion à la même base avec un autre rôle. */
  urlFor(role: string, password: string): string;
  /** Postgres vu des conteneurs du réseau donné à `startPostgres` (son alias, `postgres` par défaut, port 5432). */
  internal?: { host: string; port: number };
  stop(): Promise<void>;
}

export const POSTGRES_IMAGE = 'postgres:18-alpine';

// `pool.end()` (pg) rend la main avant que ses connexions soient coupées : arrêté dans cet intervalle,
// Postgres leur envoie une erreur que plus personne n'écoute, et Vitest échoue, tous les tests verts.
// Au plus 5 secondes : un client oublié ne bloque pas l'arrêt.
const WAIT_FOR_CLIENTS = `for _ in $(seq 50); do
  n=$(psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select count(*) from pg_stat_activity where backend_type = 'client backend' and pid <> pg_backend_pid()") || exit 0
  [ "$n" = 0 ] && exit 0
  sleep 0.1
done`;

export async function startPostgres(
  opts: { network?: StartedNetwork; alias?: string } = {},
): Promise<TestPostgres> {
  const alias = opts.alias ?? 'postgres';
  const builder = new PostgreSqlContainer(POSTGRES_IMAGE).withResourcesQuota(CONTAINER_QUOTA);
  if (opts.network) builder.withNetwork(opts.network).withNetworkAliases(alias);
  const container = await builder.start();
  const host = container.getHost();
  const port = container.getPort();
  const database = container.getDatabase();
  return {
    adminUrl: container.getConnectionUri(),
    urlFor: (role, password) =>
      `postgres://${encodeURIComponent(role)}:${encodeURIComponent(password)}@${host}:${String(port)}/${database}`,
    ...(opts.network ? { internal: { host: alias, port: 5432 } } : {}),
    stop: async () => {
      // Un conteneur déjà arrêté par son test n'a plus rien à attendre.
      await container.exec(['sh', '-c', WAIT_FOR_CLIENTS]).catch(() => undefined);
      await container.stop();
    },
  };
}
