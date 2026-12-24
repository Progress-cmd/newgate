// Montage des tests HTTP des modules qui parlent à Stalwart : Postgres (tenancy, identity, mail),
// un vrai Stalwart qui fait confiance à la clé de core, et l'app core avec des jetons RS256 locaux.
import { EMAIL_MIGRATIONS_DIR } from '@newgate/module-email';
import { IDENTITY_MIGRATIONS_DIR } from '@newgate/module-identity';
import { MAIL_MIGRATIONS_DIR } from '@newgate/module-mail';
import { TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { createLogger, newId } from '@newgate/platform';
import { createTokenVerifier } from '@newgate/platform/http';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import {
  createTestIssuer,
  startStalwartTestServer,
  type StalwartTestServer,
  type TestIssuer,
} from '@newgate/testing';
import type { FastifyInstance } from 'fastify';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { buildCoreApp } from '../src/app.ts';
import { composeModules, type CoreModules } from '../src/modules.ts';

const ISSUER = 'https://issuer.test/realms/newgate';
export const DAV_URL = 'https://dav.example.test';
export const CONTENT_URL = 'https://content.example.test';
export const APP_URL = 'https://app.example.test';

export interface Who {
  sub: string;
  tenant: string;
  email: string;
}

export interface Groupware {
  app: FastifyInstance;
  modules: CoreModules;
  stalwart: StalwartTestServer;
  logLines: string[];
  /** Tenants Acme et Globex, créés au démarrage. */
  tenants: { acme: string; globex: string };
  person(tenant: string, email: string): Who;
  /** Jeton d'accès ; `authAge` : secondes depuis la connexion, `null` pour omettre `auth_time`. */
  token(who: Who, authAge?: number | null): Promise<string>;
  call(
    who: Who | null,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts?: { json?: unknown; authAge?: number | null },
  ): Promise<{
    status: number;
    headers: Record<string, unknown>;
    body: string;
    json: Record<string, unknown>;
  }>;
  close(): Promise<void>;
}

export async function startGroupware(enabled: readonly string[]): Promise<Groupware> {
  const logLines: string[] = [];
  const logger = createLogger({
    name: 'core',
    destination: { write: (line: string) => void logLines.push(line) },
  });
  const api = await generateKeyPair('RS256', { extractable: true });
  const verifier = createTokenVerifier({
    issuer: ISSUER,
    audience: 'newgate-api',
    keys: createLocalJWKSet({
      keys: [{ ...(await exportJWK(api.publicKey)), kid: 'k1', alg: 'RS256' }],
    }),
  });
  const derived = await generateKeyPair('ES256', { extractable: true });
  const derivedJwk = { ...(await exportJWK(derived.privateKey)), kid: 'core-test' };
  const stalwartIssuer: TestIssuer = await createTestIssuer({ privateKey: derivedJwk });
  const [mdb, stalwart]: [ModuleTestDatabase, StalwartTestServer] = await Promise.all([
    startModuleTestDatabase({
      modules: [
        { module: 'tenancy', migrationsDir: TENANCY_MIGRATIONS_DIR },
        { module: 'identity', migrationsDir: IDENTITY_MIGRATIONS_DIR },
        { module: 'mail', migrationsDir: MAIL_MIGRATIONS_DIR },
        { module: 'email', migrationsDir: EMAIL_MIGRATIONS_DIR },
      ],
    }),
    startStalwartTestServer({ issuer: stalwartIssuer }),
  ]);
  const mail = {
    jmapUrl: stalwart.baseUrl,
    issuerUrl: stalwartIssuer.url,
    privateKey: derivedJwk,
    accountDomain: stalwart.technicalDomain,
    davUrl: DAV_URL,
    mailDomains: [],
    addressesOpenTo: [],
    managedAddresses: [],
  };
  const modules = composeModules(enabled, (m) => mdb.open(m), undefined, mail, {
    contentUrl: CONTENT_URL,
    appUrl: APP_URL,
  });
  const tenancy = modules.tenancy;
  if (tenancy === undefined) throw new Error('tenancy absent');
  const acme = (
    await tenancy.createTenant({ kind: 'organization', name: 'Acme', planId: 'business' })
  ).tenantId;
  const globex = (
    await tenancy.createTenant({ kind: 'organization', name: 'Globex', planId: 'pro' })
  ).tenantId;
  const app = await buildCoreApp({ modules, verifier, logger });

  async function token(who: Who, authAge: number | null = 60): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      typ: 'Bearer',
      tenant_id: who.tenant,
      email: who.email,
      ...(authAge === null ? {} : { auth_time: now - authAge }),
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setSubject(who.sub)
      .setIssuer(ISSUER)
      .setAudience('newgate-api')
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .sign(api.privateKey);
  }

  return {
    app,
    modules,
    stalwart,
    logLines,
    tenants: { acme, globex },
    person: (tenant, email) => ({ sub: newId(), tenant, email }),
    token,
    async call(who, method, url, opts = {}) {
      const headers: Record<string, string> = {};
      if (who !== null) headers.authorization = `Bearer ${await token(who, opts.authAge)}`;
      const res = await app.inject({
        method,
        url: `/api/v1${url}`,
        headers,
        ...(opts.json === undefined ? {} : { payload: opts.json as object }),
      });
      const json = res.headers['content-type']?.toString().includes('json')
        ? (JSON.parse(res.body) as Record<string, unknown>)
        : {};
      return { status: res.statusCode, headers: res.headers, body: res.body, json };
    },
    async close() {
      await app.close();
      await Promise.all([mdb.close(), stalwart.stop()]);
      await stalwartIssuer.stop();
    },
  };
}
