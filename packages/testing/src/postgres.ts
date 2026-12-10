import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedNetwork } from 'testcontainers';

export interface TestPostgres {
  /** URL du rôle d'administration (superutilisateur du conteneur). */
  adminUrl: string;
  /** URL de connexion à la même base avec un autre rôle. */
  urlFor(role: string, password: string): string;
  /** Postgres vu des conteneurs du réseau donné à `startPostgres` (alias `postgres`, port 5432). */
  internal?: { host: string; port: number };
  stop(): Promise<void>;
}

export const POSTGRES_IMAGE = 'postgres:18-alpine';

export async function startPostgres(
  opts: { network?: StartedNetwork } = {},
): Promise<TestPostgres> {
  const builder = new PostgreSqlContainer(POSTGRES_IMAGE);
  if (opts.network) builder.withNetwork(opts.network).withNetworkAliases('postgres');
  const container = await builder.start();
  const host = container.getHost();
  const port = container.getPort();
  const database = container.getDatabase();
  return {
    adminUrl: container.getConnectionUri(),
    urlFor: (role, password) =>
      `postgres://${encodeURIComponent(role)}:${encodeURIComponent(password)}@${host}:${String(port)}/${database}`,
    ...(opts.network ? { internal: { host: 'postgres', port: 5432 } } : {}),
    stop: async () => {
      await container.stop();
    },
  };
}
