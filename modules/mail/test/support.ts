// Montage commun des tests d'intégration de mail : Postgres (schéma mail) et un vrai Stalwart,
// qui fait confiance à la clé du module (émetteur de test publiant sa partie publique, D-69).
import { newId, parseTenantId, type TenantId } from '@newgate/platform';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import {
  createTestIssuer,
  startStalwartTestServer,
  type StalwartTestServer,
  type TestIssuer,
} from '@newgate/testing';
import { exportJWK, generateKeyPair } from 'jose';
import {
  createJmapClient,
  createMailModule,
  createTokenIssuer,
  MAIL_MIGRATIONS_DIR,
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
  /** Un nouvel utilisateur dans le tenant donné (ou un nouveau tenant). */
  user(tenantId?: TenantId): MailContext;
  close(): Promise<void>;
}

export async function startMailFixture(): Promise<MailFixture> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = { ...(await exportJWK(privateKey)), kid: 'mail-test' };
  const issuerServer = await createTestIssuer({ privateKey: jwk });
  const [mdb, stalwart] = await Promise.all([
    startModuleTestDatabase({ modules: [{ module: 'mail', migrationsDir: MAIL_MIGRATIONS_DIR }] }),
    startStalwartTestServer({ issuer: issuerServer }),
  ]);
  const tokens = createTokenIssuer({
    issuerUrl: issuerServer.url,
    accountDomain: stalwart.technicalDomain,
    privateKey: jwk,
  });
  const mail = createMailModule({
    db: mdb.open('mail'),
    tokens,
    jmap: createJmapClient({ baseUrl: stalwart.baseUrl }),
    accountDomain: stalwart.technicalDomain,
    davUrl: DAV_URL,
    mailDomains: ['deux.test', 'un.test'],
  });
  return {
    mdb,
    stalwart,
    issuerServer,
    tokens,
    mail,
    user: (tenantId) => ({ tenantId: tenantId ?? parseTenantId(newId()), userId: newId() }),
    async close() {
      await Promise.all([mdb.close(), stalwart.stop()]);
      await issuerServer.stop();
    },
  };
}
