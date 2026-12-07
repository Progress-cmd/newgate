import { PostgreSqlContainer } from '@testcontainers/postgresql';

export interface TestPostgres {
  /** URL du rôle d'administration (superutilisateur du conteneur). */
  adminUrl: string;
  /** URL de connexion à la même base avec un autre rôle. */
  urlFor(role: string, password: string): string;
  stop(): Promise<void>;
}

export const POSTGRES_IMAGE = 'postgres:18-alpine';

export async function startPostgres(): Promise<TestPostgres> {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  const host = container.getHost();
  const port = container.getPort();
  const database = container.getDatabase();
  return {
    adminUrl: container.getConnectionUri(),
    urlFor: (role, password) =>
      `postgres://${encodeURIComponent(role)}:${encodeURIComponent(password)}@${host}:${String(port)}/${database}`,
    stop: async () => {
      await container.stop();
    },
  };
}
