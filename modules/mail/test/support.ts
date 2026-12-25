// Montage commun des tests d'intégration de mail : Postgres (schéma mail) et un vrai Stalwart,
// qui fait confiance à la clé du module (émetteur de test publiant sa partie publique, D-69).
import { newId, parseTenantId, type TenantId } from '@newgate/platform';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import {
  createTestIssuer,
  MAIL_TEST_ISSUER_URL,
  startStalwartTestServer,
  type StalwartMailPorts,
  type StalwartTestServer,
  type TestIssuer,
} from '@newgate/testing';
import { exportJWK, generateKeyPair } from 'jose';
import {
  createCalendarCollections,
  createJmapClient,
  createMailModule,
  createTokenIssuer,
  MAIL_MIGRATIONS_DIR,
  type JmapClient,
  type MailApi,
  type MailContext,
  type TokenIssuer,
} from '../src/index.ts';

export const DAV_URL = 'https://dav.example.test';

export interface MailFixture {
  mdb: ModuleTestDatabase;
  stalwart: StalwartTestServer;
  issuerServer: TestIssuer;
  tokens: TokenIssuer;
  mail: MailApi;
  /** Le même module dans un autre processus : même base, même Stalwart, files séparées. */
  createMail(
    jmap?: (real: JmapClient) => JmapClient,
    mailboxBytes?: (tenantId: TenantId) => Promise<number>,
  ): MailApi;
  /** Un nouvel utilisateur dans le tenant donné (ou un nouveau tenant). */
  user(tenantId?: TenantId): MailContext;
  close(): Promise<void>;
}

/** Le même montage avec les écoutes SMTP et IMAP de Stalwart ; `un.test` reçoit les alias. */
export async function startMailClientsFixture(): Promise<
  MailFixture & { stalwart: StalwartTestServer & StalwartMailPorts }
> {
  const ports: { server?: StalwartTestServer & StalwartMailPorts } = {};
  const fixture = await startMailFixture(async (issuer) => {
    ports.server = await startStalwartTestServer({
      issuer,
      mail: true,
      mailDomains: ['un.test', 'deux.test'],
    });
    return ports.server;
  }, MAIL_TEST_ISSUER_URL);
  if (ports.server === undefined) throw new Error('Stalwart absent');
  return { ...fixture, stalwart: ports.server };
}

/** Tenant dont les membres peuvent créer des adresses (`mail.openTo`, D-105). */
export const OPEN_TENANT = parseTenantId(newId());
/** Adresse d'`instance.yaml`, pas encore posée. */
export const MANAGED_ADDRESS = 'attribuee@un.test';
/** Place d'une boîte, assez grande pour ne gêner aucun autre test. */
export const MAILBOX_BYTES = 1_000_000_000;

export async function startMailFixture(
  start: (issuer: TestIssuer) => Promise<StalwartTestServer> = (issuer) =>
    startStalwartTestServer({ issuer }),
  issuerUrl?: string,
): Promise<MailFixture> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = { ...(await exportJWK(privateKey)), kid: 'mail-test' };
  const issuerServer = await createTestIssuer({
    privateKey: jwk,
    ...(issuerUrl === undefined ? {} : { publicUrl: issuerUrl }),
  });
  const [mdb, stalwart] = await Promise.all([
    startModuleTestDatabase({ modules: [{ module: 'mail', migrationsDir: MAIL_MIGRATIONS_DIR }] }),
    start(issuerServer),
  ]);
  const tokens = createTokenIssuer({
    issuerUrl: issuerServer.url,
    accountDomain: stalwart.technicalDomain,
    privateKey: jwk,
  });
  const db = mdb.open('mail');
  const createMail = (
    wrap: (real: JmapClient) => JmapClient = (real) => real,
    mailboxBytes: (tenantId: TenantId) => Promise<number> = () => Promise.resolve(MAILBOX_BYTES),
  ) =>
    createMailModule({
      db,
      tokens,
      jmap: wrap(createJmapClient({ baseUrl: stalwart.baseUrl })),
      calendars: createCalendarCollections({ baseUrl: stalwart.baseUrl }),
      accountDomain: stalwart.technicalDomain,
      davUrl: DAV_URL,
      mailDomains: ['deux.test', 'un.test'],
      addressesOpenTo: [OPEN_TENANT],
      managedAddresses: [MANAGED_ADDRESS],
      mailboxBytes,
    });
  return {
    mdb,
    stalwart,
    issuerServer,
    tokens,
    mail: createMail(),
    createMail,
    user: (tenantId) => ({ tenantId: tenantId ?? parseTenantId(newId()), userId: newId() }),
    async close() {
      await Promise.all([mdb.close(), stalwart.stop()]);
      await issuerServer.stop();
    },
  };
}
