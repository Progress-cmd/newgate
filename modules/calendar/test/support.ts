// Montage commun des tests du module calendar : Postgres (schéma mail) et un vrai Stalwart qui fait
// confiance à la clé du module mail (D-67, D-69).
import { readFileSync } from 'node:fs';
import {
  createCalendarCollections,
  createJmapClient,
  createMailModule,
  createTokenIssuer,
  MAIL_MIGRATIONS_DIR,
  type MailApi,
  type MailContext,
  type TokenIssuer,
} from '@newgate/module-mail';
import { newId, parseTenantId, type TenantId } from '@newgate/platform';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import {
  createTestIssuer,
  startStalwartTestServer,
  type StalwartTestServer,
  type TestIssuer,
} from '@newgate/testing';
import { exportJWK, generateKeyPair } from 'jose';
import { type CalendarApi, createCalendarModule } from '../src/index.ts';

/** Tenant dont les boîtes sont pleines dès l'ouverture (D-120). */
export const FULL_TENANT = parseTenantId(newId());

export interface CalendarFixture {
  stalwart: StalwartTestServer;
  tokens: TokenIssuer;
  mail: MailApi;
  calendar: CalendarApi;
  /** Un nouvel utilisateur, dans le tenant donné ou dans le tenant commun des tests. */
  user(tenantId?: TenantId): MailContext;
  close(): Promise<void>;
}

export async function startCalendarFixture(
  /** Adresses mail de chaque utilisateur, sans monter les écoutes mail. */
  { identities = [] }: { identities?: readonly string[] } = {},
): Promise<CalendarFixture> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = { ...(await exportJWK(privateKey)), kid: 'calendar-test' };
  const issuer: TestIssuer = await createTestIssuer({ privateKey: jwk });
  const [mdb, stalwart]: [ModuleTestDatabase, StalwartTestServer] = await Promise.all([
    startModuleTestDatabase({ modules: [{ module: 'mail', migrationsDir: MAIL_MIGRATIONS_DIR }] }),
    startStalwartTestServer({ issuer }),
  ]);
  const tokens = createTokenIssuer({
    issuerUrl: issuer.url,
    accountDomain: stalwart.technicalDomain,
    privateKey: jwk,
  });
  const mail = createMailModule({
    db: mdb.open('mail'),
    tokens,
    jmap: createJmapClient({ baseUrl: stalwart.baseUrl }),
    calendars: createCalendarCollections({ baseUrl: stalwart.baseUrl }),
    accountDomain: stalwart.technicalDomain,
    davUrl: 'https://dav.example.test',
    mailboxBytes: (tenantId) => Promise.resolve(tenantId === FULL_TENANT ? 1 : 1_000_000_000),
  });
  const tenant = parseTenantId(newId());
  return {
    stalwart,
    tokens,
    mail,
    calendar: createCalendarModule({
      mail: {
        ...mail,
        listIdentities: () =>
          Promise.resolve(identities.map((email, i) => ({ id: String(i), email, name: '' }))),
      },
    }),
    user: (tenantId = tenant) => ({ tenantId, userId: newId() }),
    async close() {
      await Promise.all([mdb.close(), stalwart.stop()]);
      await issuer.stop();
    },
  };
}

/** Fichier du corpus `tools/compat/calendar/`. */
export const corpus = (file: string): string =>
  readFileSync(new URL(`../../../tools/compat/calendar/${file}`, import.meta.url), 'utf8');

/** Corps d'une requête en flux, comme le reçoit mail.uploadBlob. */
export function streamOf(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes);
      c.close();
    },
  });
}
