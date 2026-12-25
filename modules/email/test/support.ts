// Montage commun des tests du module email : Postgres (schéma mail) et un vrai Stalwart avec ses
// écoutes mail. Les adresses `<nom>@un.test` sont posées par un plan, comme `admin mail-addresses`.
import {
  createCalendarCollections,
  createJmapClient,
  createMailModule,
  createTokenIssuer,
  MAIL_MIGRATIONS_DIR,
  type MailApi,
  type MailContext,
} from '@newgate/module-mail';
import { type ModuleDatabase, newId, parseTenantId, type TenantId } from '@newgate/platform';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import {
  createTestIssuer,
  MAIL_TEST_ISSUER_URL,
  startStalwartTestServer,
  type StalwartMailPorts,
  type StalwartTestServer,
} from '@newgate/testing';
import { EMAIL_MIGRATIONS_DIR } from '../src/index.ts';
import { exportJWK, generateKeyPair } from 'jose';

/** Tenant dont les boîtes sont pleines dès l'ouverture (D-120). */
export const FULL_TENANT = parseTenantId(newId());

export interface EmailFixture {
  stalwart: StalwartTestServer & StalwartMailPorts;
  mail: MailApi;
  /** Base du module email (imports). */
  db: ModuleDatabase;
  user(tenantId?: TenantId): MailContext;
  /** Ouvre les comptes et leur donne ces adresses (`un.test`). */
  addresses(entries: readonly (readonly [MailContext, readonly string[]])[]): Promise<void>;
  close(): Promise<void>;
}

export const DOMAIN = 'un.test';

/** Origine de contenu des tests, et comptes toujours actifs. */
export const CONTENT = {
  contentUrl: 'https://content.example.test',
  isActive: () => Promise.resolve(true),
};

/**
 * Les requêtes de core ne comptent pas dans la limite par adresse, comme en production (fait 13) :
 * ici, core arrive par la passerelle d'un réseau Docker.
 */
const UNLIMITED_CORE = ['172.16.0.0/12', '192.168.0.0/16']
  .map((address, i) =>
    JSON.stringify({
      '@type': 'upsert',
      object: 'AllowedIp',
      matchOn: ['address'],
      value: { [`core-${String(i)}`]: { address, reason: 'core de test' } },
    }),
  )
  .join('\n');

export async function startEmailFixture(): Promise<EmailFixture> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = { ...(await exportJWK(privateKey)), kid: 'email-test' };
  const issuer = await createTestIssuer({ privateKey: jwk, publicUrl: MAIL_TEST_ISSUER_URL });
  const [mdb, stalwart]: [ModuleTestDatabase, StalwartTestServer & StalwartMailPorts] =
    await Promise.all([
      startModuleTestDatabase({
        modules: [
          { module: 'mail', migrationsDir: MAIL_MIGRATIONS_DIR },
          { module: 'email', migrationsDir: EMAIL_MIGRATIONS_DIR },
        ],
      }),
      startStalwartTestServer({
        issuer,
        mail: true,
        mailDomains: [DOMAIN],
        extraPlan: UNLIMITED_CORE,
      }),
    ]);
  const mail = createMailModule({
    db: mdb.open('mail'),
    tokens: createTokenIssuer({
      issuerUrl: issuer.url,
      accountDomain: stalwart.technicalDomain,
      privateKey: jwk,
    }),
    jmap: createJmapClient({ baseUrl: stalwart.baseUrl }),
    calendars: createCalendarCollections({ baseUrl: stalwart.baseUrl }),
    accountDomain: stalwart.technicalDomain,
    davUrl: 'https://dav.example.test',
    mailboxBytes: (tenantId) => Promise.resolve(tenantId === FULL_TENANT ? 1 : 1_000_000_000),
    mailDomains: [DOMAIN],
  });
  return {
    stalwart,
    mail,
    db: mdb.open('email'),
    user: (tenantId) => ({ tenantId: tenantId ?? parseTenantId(newId()), userId: newId() }),
    async addresses(entries) {
      for (const [ctx] of entries) await mail.ensureAccount(ctx);
      const plan = [
        {
          '@type': 'upsert',
          object: 'Domain',
          matchOn: ['name'],
          value: { dom: { name: DOMAIN } },
        },
        ...entries.map(([ctx, names], i) => ({
          '@type': 'upsert',
          object: 'Account',
          matchOn: ['name'],
          value: {
            [`acc-${String(i)}`]: {
              '@type': 'User',
              name: ctx.userId,
              aliases: Object.fromEntries(
                names.map((name, n) => [String(n), { name, domainId: '#dom', enable: true }]),
              ),
            },
          },
        })),
      ];
      await stalwart.applyPlan(plan.map((op) => JSON.stringify(op)).join('\n'));
    },
    async close() {
      await Promise.all([mdb.close(), stalwart.stop()]);
      await issuer.stop();
    },
  };
}
