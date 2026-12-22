// `core` complet avec l'hôte WOPI, sur une base et un stockage jetables, pour `pnpm test:office`.
import { loadCoreConfig, startCore } from '@newgate/core';
import { AUTHZ_MIGRATIONS_DIR } from '@newgate/module-authz';
import {
  createS3BlobStorage,
  DRIVE_MIGRATIONS_DIR,
  type EditableFormats,
} from '@newgate/module-drive';
import { IDENTITY_MIGRATIONS_DIR } from '@newgate/module-identity';
import { createTenancyModule, TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { newId } from '@newgate/platform';
import { modulePassword, startModuleTestDatabase } from '@newgate/platform/testing';
import { startS3 } from '@newgate/testing';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const ISSUER = 'https://issuer.test/realms/newgate';
const BUCKET = 'newgate-office-test';

export interface EditSession {
  nodeId: string;
  accessToken: string;
  accessTokenTtl: number;
}

export interface OfficeCore {
  url: string;
  /** Dépose un fichier et ouvre une session d'édition dessus, par l'API, comme l'appli. */
  openFile(name: string, content: Uint8Array): Promise<EditSession>;
  close(): Promise<void>;
}

export async function startOfficeCore(opts: {
  /** Adresse de core vue par l'éditeur, qu'il signe. */
  wopiUrl: string;
  /** Adresse de l'éditeur, pour sa découverte. */
  editorUrl: string;
  officeFormats?: EditableFormats;
}): Promise<OfficeCore> {
  const [mdb, s3] = await Promise.all([
    startModuleTestDatabase({
      modules: [
        { module: 'tenancy', migrationsDir: TENANCY_MIGRATIONS_DIR },
        { module: 'identity', migrationsDir: IDENTITY_MIGRATIONS_DIR },
        { module: 'authz', migrationsDir: AUTHZ_MIGRATIONS_DIR },
        { module: 'drive', migrationsDir: DRIVE_MIGRATIONS_DIR },
      ],
    }),
    startS3(),
  ]);
  const { endpoint, region, accessKeyId, secretAccessKey } = s3;
  const storage = createS3BlobStorage({
    ...{ endpoint, region, bucket: BUCKET, accessKeyId, secretAccessKey },
  });
  await storage.ensureBucket();
  storage.close();

  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const identityProvider: typeof fetch = (input) => {
    const url = input instanceof Request ? input.url : String(input);
    return Promise.resolve(
      Response.json(
        url.includes('/.well-known/')
          ? { issuer: ISSUER, jwks_uri: `${ISSUER}/certs` }
          : { keys: [jwk] },
      ),
    );
  };
  const databaseUrl = (module: string) => mdb.env.db.urlFor(`ng_${module}`, modulePassword(module));
  const core = await startCore(
    loadCoreConfig({
      NEWGATE_LOG_LEVEL: 'silent',
      NEWGATE_HTTP_PORT: '0',
      NEWGATE_OIDC_ISSUER: ISSUER,
      NEWGATE_DATABASE_URL_TENANCY: databaseUrl('tenancy'),
      NEWGATE_DATABASE_URL_IDENTITY: databaseUrl('identity'),
      NEWGATE_DATABASE_URL_AUTHZ: databaseUrl('authz'),
      NEWGATE_DATABASE_URL_DRIVE: databaseUrl('drive'),
      NEWGATE_S3_ENDPOINT: endpoint,
      NEWGATE_S3_REGION: region,
      NEWGATE_S3_BUCKET: BUCKET,
      NEWGATE_S3_ACCESS_KEY_ID: accessKeyId,
      NEWGATE_S3_SECRET_ACCESS_KEY: secretAccessKey,
      NEWGATE_APP_URL: 'https://app.newgate.test',
      NEWGATE_OFFICE_PUBLIC_URL: 'https://office.newgate.test',
      NEWGATE_OFFICE_INTERNAL_URL: opts.editorUrl,
      NEWGATE_OFFICE_WOPI_URL: opts.wopiUrl,
    }),
    {
      fetch: identityProvider,
      ...(opts.officeFormats === undefined ? {} : { officeFormats: opts.officeFormats }),
    },
  );

  const tenancy = createTenancyModule({ db: mdb.open('tenancy') });
  const { tenantId } = await tenancy.createTenant({
    ...{ kind: 'organization', name: 'Acme', planId: 'business' },
  });
  const token = await new SignJWT({ typ: 'Bearer', tenant_id: tenantId, email: 'alice@acme.test' })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(newId())
    .setIssuer(ISSUER)
    .setAudience('newgate-api')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(privateKey);

  async function api(
    method: string,
    path: string,
    body?: object | Uint8Array<ArrayBuffer>,
  ): Promise<Record<string, unknown>> {
    const binary = body instanceof Uint8Array;
    const response = await fetch(`${core.url}/api/v1/drive${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined
          ? {}
          : { 'content-type': binary ? 'application/octet-stream' : 'application/json' }),
      },
      ...(body === undefined ? {} : { body: binary ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path} → ${String(response.status)} ${text}`);
    return JSON.parse(text) as Record<string, unknown>;
  }

  return {
    url: core.url,
    async openFile(name, content) {
      const parentId = (await api('GET', '/root')).nodeId;
      const upload = await api('POST', '/uploads', {
        ...{ parentId, name, sizeBytes: content.length },
      });
      const file = await api(
        'PUT',
        `/uploads/${String(upload.uploadId)}/content`,
        new Uint8Array(content),
      );
      const nodeId = String(file.nodeId);
      // Pas de worker ici : le contenu déposé est déclaré sain, comme le ferait l'analyse (D-90 refuse
      // d'éditer un dépôt encore en analyse).
      await mdb.env.superuser.query(
        `update drive.blobs set scan_status = 'clean', scanned_seq = scan_seq
          where blob_id = (select blob_id from drive.nodes where node_id = $1)`,
        [nodeId],
      );
      const session = await api('POST', `/nodes/${nodeId}/edit`);
      return {
        nodeId,
        accessToken: String(session.accessToken),
        accessTokenTtl: Number(session.accessTokenTtl),
      };
    },
    async close() {
      await core.close();
      await Promise.all([mdb.close(), s3.stop()]);
    },
  };
}
