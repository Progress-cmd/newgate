import { loadEmailConfig } from '@newgate/module-email';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError } from '@newgate/platform';
import { describe, expect, it } from 'vitest';
import { loadCoreConfig } from './config.ts';

const URLS = {
  NEWGATE_DATABASE_URL_TENANCY: 'postgres://ng_tenancy:p@db/newgate',
  NEWGATE_DATABASE_URL_IDENTITY: 'postgres://ng_identity:p@db/newgate',
  NEWGATE_DATABASE_URL_AUTHZ: 'postgres://ng_authz:p@db/newgate',
  NEWGATE_DATABASE_URL_DRIVE: 'postgres://ng_drive:p@db/newgate',
};
const S3 = {
  NEWGATE_S3_ENDPOINT: 'http://seaweedfs:8333',
  NEWGATE_S3_BUCKET: 'newgate',
  NEWGATE_S3_ACCESS_KEY_ID: 'newgate',
  NEWGATE_S3_SECRET_ACCESS_KEY: 'dev-s3-secret',
};
const ISSUER = 'https://auth.example.test/realms/newgate';

function keysOf(fn: () => unknown): string[] {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).issues.map((i) => i.key);
  }
  throw new Error('ConfigError attendue');
}

describe('loadCoreConfig', () => {
  it('requires an https issuer', () => {
    expect(keysOf(() => loadCoreConfig({ ...URLS }))).toContain('NEWGATE_OIDC_ISSUER');
    expect(
      keysOf(() =>
        loadCoreConfig({ ...URLS, NEWGATE_OIDC_ISSUER: 'http://auth.example.test/realms/newgate' }),
      ),
    ).toContain('NEWGATE_OIDC_ISSUER');
  });

  it('requires a database URL per enabled module', () => {
    expect(
      keysOf(() =>
        loadCoreConfig({
          NEWGATE_OIDC_ISSUER: ISSUER,
          NEWGATE_MODULES: 'tenancy,identity',
          NEWGATE_DATABASE_URL_TENANCY: URLS.NEWGATE_DATABASE_URL_TENANCY,
        }),
      ),
    ).toEqual(['NEWGATE_DATABASE_URL_IDENTITY']);
  });

  it('refuses identity without tenancy', () => {
    expect(
      keysOf(() =>
        loadCoreConfig({ ...URLS, NEWGATE_OIDC_ISSUER: ISSUER, NEWGATE_MODULES: 'identity' }),
      ),
    ).toEqual(['NEWGATE_MODULES']);
  });

  it('applies defaults', () => {
    expect(loadCoreConfig({ ...URLS, ...S3, NEWGATE_OIDC_ISSUER: ISSUER })).toEqual({
      modules: ['tenancy', 'identity', 'authz', 'drive'],
      databaseUrls: {
        tenancy: URLS.NEWGATE_DATABASE_URL_TENANCY,
        identity: URLS.NEWGATE_DATABASE_URL_IDENTITY,
        authz: URLS.NEWGATE_DATABASE_URL_AUTHZ,
        drive: URLS.NEWGATE_DATABASE_URL_DRIVE,
      },
      oidc: { issuer: ISSUER, audience: 'newgate-api' },
      http: { host: '127.0.0.1', port: 3000 },
      trustedProxies: [],
      logLevel: 'info',
      mail: null,
      email: null,
      office: null,
      drive: {
        storage: {
          endpoint: 'http://seaweedfs:8333',
          region: 'us-east-1',
          bucket: 'newgate',
          accessKeyId: 'newgate',
          secretAccessKey: 'dev-s3-secret',
        },
        maxUploadBytes: 20 * 2 ** 30,
      },
    });
  });

  it('requires the S3 settings and a valid upload cap when drive is enabled, without quoting them', () => {
    try {
      loadCoreConfig({
        ...URLS,
        NEWGATE_OIDC_ISSUER: ISSUER,
        NEWGATE_S3_SECRET_ACCESS_KEY: 'dev-s3-secret',
        NEWGATE_DRIVE_MAX_UPLOAD_BYTES: '-1',
      });
      throw new Error('ConfigError attendue');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const issues = (error as ConfigError).issues;
      expect(issues.map((i) => i.key)).toEqual(
        expect.arrayContaining([
          'NEWGATE_S3_ENDPOINT',
          'NEWGATE_S3_BUCKET',
          'NEWGATE_DRIVE_MAX_UPLOAD_BYTES',
        ]),
      );
      expect(JSON.stringify(issues)).not.toContain('dev-s3-secret');
    }
  });

  it('needs no S3 settings without drive', () => {
    expect(
      loadCoreConfig({ ...URLS, NEWGATE_OIDC_ISSUER: ISSUER, NEWGATE_MODULES: 'tenancy' }).drive,
    ).toBeNull();
  });

  describe('content origin shared with the drive previews (D-94)', () => {
    const base = { ...URLS, ...S3, NEWGATE_OIDC_ISSUER: ISSUER };
    const origins = {
      NEWGATE_APP_URL: 'https://app.example.org/',
      NEWGATE_CONTENT_URL: 'https://content.example.org/',
    };

    it('gives it to the drive when present, without the mail', () => {
      expect(loadCoreConfig({ ...base, ...origins }).drive?.contentUrl).toBe(
        'https://content.example.org',
      );
    });

    it('leaves previews off without it', () => {
      for (const env of [base, { ...base, ...origins, NEWGATE_CONTENT_URL: '' }]) {
        const { drive } = loadCoreConfig(env);
        expect(drive).not.toBeNull();
        expect(drive).not.toHaveProperty('contentUrl');
      }
    });

    it('refuses to start with the origin of the app, or one that is not an https origin', () => {
      for (const url of [
        'https://app.example.org',
        'http://content.example.org',
        'https://content.example.org/x',
      ]) {
        expect(
          keysOf(() => loadCoreConfig({ ...base, ...origins, NEWGATE_CONTENT_URL: url })),
          url,
        ).toEqual(['NEWGATE_CONTENT_URL']);
      }
    });

    it('needs the origin of the app, to tell them apart', () => {
      const { NEWGATE_CONTENT_URL } = origins;
      expect(keysOf(() => loadCoreConfig({ ...base, NEWGATE_CONTENT_URL }))).toEqual([
        'NEWGATE_APP_URL',
      ]);
    });
  });

  describe('office editor (D-85), all or nothing', () => {
    const base = { ...URLS, ...S3, NEWGATE_OIDC_ISSUER: ISSUER };
    const office = {
      NEWGATE_OFFICE_PUBLIC_URL: 'https://office.example.org',
      NEWGATE_OFFICE_INTERNAL_URL: 'http://collabora:9980',
      NEWGATE_OFFICE_WOPI_URL: 'http://newgate-core:3000',
      NEWGATE_APP_URL: 'https://app.example.org',
    };

    it('reads the addresses', () => {
      expect(loadCoreConfig({ ...base, ...office }).office).toEqual({
        publicUrl: 'https://office.example.org',
        internalUrl: 'http://collabora:9980',
        wopiUrl: 'http://newgate-core:3000',
        appUrl: 'https://app.example.org',
      });
    });

    it('stays off when no office variable has a value', () => {
      const { NEWGATE_APP_URL } = office;
      expect(
        loadCoreConfig({ ...base, NEWGATE_APP_URL, NEWGATE_OFFICE_PUBLIC_URL: '' }).office,
      ).toBeNull();
    });

    it.each(Object.keys(office))('refuses to start without %s, naming it', (missing) => {
      expect(keysOf(() => loadCoreConfig({ ...base, ...office, [missing]: undefined }))).toEqual([
        missing,
      ]);
    });

    it.each([
      ['NEWGATE_OFFICE_PUBLIC_URL', 'http://office.example.org'],
      ['NEWGATE_OFFICE_PUBLIC_URL', 'https://office.example.org/editeur'],
      ['NEWGATE_OFFICE_PUBLIC_URL', office.NEWGATE_APP_URL],
      ['NEWGATE_OFFICE_INTERNAL_URL', 'ftp://collabora'],
      ['NEWGATE_OFFICE_WOPI_URL', 'http://newgate-core:3000/wopi?x=1'],
    ])('refuses %s = %s', (key, value) => {
      expect(keysOf(() => loadCoreConfig({ ...base, ...office, [key]: value }))).toEqual([key]);
    });
  });

  it('accepts port 0 and an explicit host', () => {
    const config = loadCoreConfig({
      ...URLS,
      ...S3,
      NEWGATE_OIDC_ISSUER: ISSUER,
      NEWGATE_HTTP_PORT: '0',
      NEWGATE_HTTP_HOST: '0.0.0.0',
    });
    expect(config.http).toEqual({ host: '0.0.0.0', port: 0 });
  });

  it('reads the trusted proxies as a comma-separated list of CIDR blocks', () => {
    const base = { ...URLS, ...S3, NEWGATE_OIDC_ISSUER: ISSUER };
    expect(
      loadCoreConfig({ ...base, NEWGATE_TRUSTED_PROXIES: '172.18.0.0/16, 10.0.0.0/8' })
        .trustedProxies,
    ).toEqual(['172.18.0.0/16', '10.0.0.0/8']);
    expect(keysOf(() => loadCoreConfig({ ...base, NEWGATE_TRUSTED_PROXIES: '0.0.0.0/0' }))).toEqual(
      ['NEWGATE_TRUSTED_PROXIES'],
    );
    expect(keysOf(() => loadCoreConfig({ ...base, NEWGATE_TRUSTED_PROXIES: 'edge' }))).toEqual([
      'NEWGATE_TRUSTED_PROXIES',
    ]);
  });

  it('reads an optional internal discovery URL for the issuer', () => {
    const base = { ...URLS, ...S3, NEWGATE_OIDC_ISSUER: ISSUER };
    expect(loadCoreConfig(base).oidc.discoveryBase).toBeUndefined();
    const internal = 'http://keycloak:8080/realms/newgate';
    expect(
      loadCoreConfig({ ...base, NEWGATE_OIDC_DISCOVERY_BASE: internal }).oidc.discoveryBase,
    ).toBe(internal);
    expect(
      keysOf(() => loadCoreConfig({ ...base, NEWGATE_OIDC_DISCOVERY_BASE: 'ftp://keycloak/x' })),
    ).toEqual(['NEWGATE_OIDC_DISCOVERY_BASE']);
  });

  it('reads the Stalwart settings when mail is enabled, without quoting the key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'core-mail-'));
    const keyFile = join(dir, 'key.json');
    const d = 'dev-private-scalar-not-a-real-key';
    writeFileSync(
      keyFile,
      JSON.stringify({ kty: 'EC', crv: 'P-256', x: 'x', y: 'y', d, kid: 'k1' }),
    );
    const base = {
      ...URLS,
      NEWGATE_DATABASE_URL_MAIL: 'postgres://ng_mail:p@db/newgate',
      NEWGATE_OIDC_ISSUER: ISSUER,
      NEWGATE_MODULES: 'tenancy,identity,mail',
    };
    const mail = {
      NEWGATE_STALWART_JMAP_URL: 'http://newgate-stalwart:8080',
      NEWGATE_STALWART_ISSUER: 'http://newgate-stalwart-issuer:8080',
      NEWGATE_STALWART_TOKEN_KEY_FILE: keyFile,
      NEWGATE_STALWART_ACCOUNT_DOMAIN: 'dav.example.org',
      NEWGATE_DAV_URL: 'https://dav.example.org',
    };
    const config = loadCoreConfig({ ...base, ...mail });
    expect(config.modules).toEqual(['tenancy', 'identity', 'mail']);
    expect(config.mail).toMatchObject({
      jmapUrl: mail.NEWGATE_STALWART_JMAP_URL,
      davUrl: mail.NEWGATE_DAV_URL,
    });
    expect(
      keysOf(() => loadCoreConfig({ ...base, NEWGATE_STALWART_TOKEN_KEY_FILE: keyFile })),
    ).toEqual(expect.arrayContaining(['NEWGATE_STALWART_JMAP_URL', 'NEWGATE_DAV_URL']));
    try {
      loadCoreConfig({ ...base, ...mail, NEWGATE_STALWART_TOKEN_KEY_FILE: join(dir, 'none') });
    } catch (error) {
      expect(String(error)).not.toContain(d);
    }
  });

  it('enables calendar over mail, without a database of its own (D-58)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'core-calendar-'));
    const keyFile = join(dir, 'key.json');
    writeFileSync(
      keyFile,
      JSON.stringify({ kty: 'EC', crv: 'P-256', x: 'x', y: 'y', d: 'd', kid: 'k1' }),
    );
    const env = {
      ...URLS,
      NEWGATE_DATABASE_URL_MAIL: 'postgres://ng_mail:p@db/newgate',
      NEWGATE_DATABASE_URL_EMAIL: 'postgres://ng_email:p@db/newgate',
      NEWGATE_OIDC_ISSUER: ISSUER,
      NEWGATE_STALWART_JMAP_URL: 'http://newgate-stalwart:8080',
      NEWGATE_STALWART_ISSUER: 'http://newgate-stalwart-issuer:8080',
      NEWGATE_STALWART_TOKEN_KEY_FILE: keyFile,
      NEWGATE_STALWART_ACCOUNT_DOMAIN: 'dav.example.org',
      NEWGATE_DAV_URL: 'https://dav.example.org',
    };
    const config = loadCoreConfig({
      ...env,
      NEWGATE_CONTENT_URL: 'https://content.example.org',
      NEWGATE_APP_URL: 'https://app.example.org/',
      NEWGATE_MODULES: 'tenancy,identity,mail,calendar,contacts,email',
    });
    expect(config.modules).toEqual([
      'tenancy',
      'identity',
      'mail',
      'calendar',
      'contacts',
      'email',
    ]);
    expect(config.email).toEqual({
      contentUrl: 'https://content.example.org',
      appUrl: 'https://app.example.org',
    });
    expect(Object.keys(config.databaseUrls)).not.toContain('calendar');
    expect(Object.keys(config.databaseUrls)).not.toContain('contacts');
    expect(() => loadCoreConfig({ ...env, NEWGATE_MODULES: 'tenancy,identity,calendar' })).toThrow(
      ConfigError,
    );
  });

  it('refuses a content origin missing, shared with the app or wider than an origin (D-77)', () => {
    const issuesOf = (env: Record<string, string>) => {
      try {
        loadEmailConfig(env);
        return [];
      } catch (error) {
        return error instanceof ConfigError ? error.issues.map((issue) => issue.key) : [error];
      }
    };
    const NEWGATE_APP_URL = 'https://app.example.org';
    expect(issuesOf({ NEWGATE_APP_URL })).toEqual(['NEWGATE_CONTENT_URL']);
    for (const url of [
      NEWGATE_APP_URL,
      'http://content.example.org',
      'https://content.example.org/x',
      "https://content.example.org; script-src 'unsafe-inline'",
    ]) {
      expect(issuesOf({ NEWGATE_APP_URL, NEWGATE_CONTENT_URL: url }), url).toEqual([
        'NEWGATE_CONTENT_URL',
      ]);
    }
  });

  it('keeps mail off by default until the production stack runs Stalwart (task 13)', () => {
    const config = loadCoreConfig({ ...URLS, ...S3, NEWGATE_OIDC_ISSUER: ISSUER });
    expect(config.modules).not.toContain('mail');
    expect(config.mail).toBeNull();
  });
});
