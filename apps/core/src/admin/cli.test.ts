// CLI d'administration (image core) : usage, et variables manquantes nommées sans leur valeur.
import { describe, expect, it } from 'vitest';
import { runAdmin } from './cli.ts';

const MAIL_ENV = {
  NEWGATE_DATABASE_URL_TENANCY: 'postgres://ng_tenancy:dev-x@127.0.0.1:1/newgate',
  NEWGATE_DATABASE_URL_IDENTITY: 'postgres://ng_identity:dev-x@127.0.0.1:1/newgate',
  NEWGATE_DATABASE_URL_MAIL: 'postgres://ng_mail:dev-x@127.0.0.1:1/newgate',
  NEWGATE_PG_BACKUP_URL: 'postgres://newgate_backup:dev-x@127.0.0.1:1/newgate',
  NEWGATE_KEYCLOAK_URL: 'http://127.0.0.1:1',
  NEWGATE_KEYCLOAK_ADMIN_CLIENT_SECRET: 'dev-admin-client-secret',
};

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { out: (line: string) => out.push(line), err: (line: string) => err.push(line) },
    out,
    err,
  };
}

describe('admin CLI', () => {
  it('answers 1 and shows the usage without a command', async () => {
    const { io, err } = capture();
    expect(await runAdmin([], {}, io)).toBe(1);
    expect(err.join('\n')).toContain('usage : admin <commande>');
  });

  it('answers 1 and shows the usage for an unknown command', async () => {
    const { io, err } = capture();
    expect(await runAdmin(['drop-everything'], {}, io)).toBe(1);
    expect(err.join('\n')).toContain('commande inconnue');
    expect(err.join('\n')).toContain('verify-storage');
  });

  it('names a missing variable, never the value of the others', async () => {
    const { io, out, err } = capture();
    const secret = 'postgres://newgate_owner:sup3r-s3cret-value@db:5432/newgate';
    const code = await runAdmin(['bootstrap'], { NEWGATE_PG_OWNER_URL: secret }, io);
    expect(code).toBe(1);
    const text = [...out, ...err].join('\n');
    expect(text).toContain('NEWGATE_PG_SUPERUSER_URL');
    expect(text).not.toContain('sup3r-s3cret-value');
  });

  it('names an invalid variable without echoing it', async () => {
    const { io, err } = capture();
    const code = await runAdmin(
      ['verify-storage'],
      { NEWGATE_PG_BACKUP_URL: 'not-a-url-but-a-s3cret' },
      io,
    );
    expect(code).toBe(1);
    expect(err.join('\n')).toContain('NEWGATE_PG_BACKUP_URL');
    expect(err.join('\n')).not.toContain('s3cret');
  });

  it('refuses create-tenant without its options, or with an unknown plan', async () => {
    const { io, err } = capture();
    expect(await runAdmin(['create-tenant', '--org', 'acme'], {}, io)).toBe(1);
    expect(err.join('\n')).toContain('--name');
    expect(
      await runAdmin(
        ['create-tenant', '--org', 'acme', '--name', 'Acme', '--plan', 'gold'],
        {},
        io,
      ),
    ).toBe(1);
    expect(err.join('\n')).toContain('--plan');
  });

  it('refuses verify-storage with a tenant that is not a UUID', async () => {
    const { io, err } = capture();
    expect(await runAdmin(['verify-storage', '--tenant', 'acme'], {}, io)).toBe(1);
    expect(err.join('\n')).toContain('--tenant');
  });

  it.each([[], ['purge'], ['revoke', '--tenant', 'acme'], ['revoke', 'acme']])(
    'refuses office %j with its usage',
    async (...args) => {
      const { io, err } = capture();
      expect(await runAdmin(['office', ...args], {}, io)).toBe(1);
      expect(err.join('\n')).toContain('office revoke');
    },
  );

  it.each([[], ['purge'], ['failed'], ['failed', 'purge'], ['failed', 'list', '--bogus']])(
    'refuses events %j with its usage',
    async (...args) => {
      const { io, err } = capture();
      expect(await runAdmin(['events', ...args], {}, io)).toBe(1);
      expect(err.join('\n')).toContain('events failed');
    },
  );

  it('names the relay variable of the module, without a value, when it is missing', async () => {
    const { io, err } = capture();
    expect(await runAdmin(['events', 'failed', 'list', '--module', 'drive'], {}, io)).toBe(1);
    expect(err.join('\n')).toContain('NEWGATE_RELAY_DATABASE_URL_DRIVE');
  });

  it.each(['mail-suspend', 'mail-resume'])(
    'refuses %s without a tenant and a user',
    async (name) => {
      const { io, err } = capture();
      expect(await runAdmin([name, '--tenant', 'acme'], {}, io)).toBe(1);
      expect(err.join('\n')).toContain('--tenant <uuid> --user <uuid>');
    },
  );

  it('reads mail-addresses.json on stdin and refuses an invalid one without quoting it', async () => {
    const { io, out, err } = capture();
    const code = await runAdmin(['mail-addresses'], MAIL_ENV, {
      ...io,
      stdin: () => Promise.resolve('{"technicalDomain":"pas un nom d’hôte"}'),
    });
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(err.join('\n')).toContain('mail-addresses.json');
    expect(err.join('\n')).not.toContain('pas un nom');
  });

  it('prints the DNS records from the addresses file followed by the zones of Stalwart', async () => {
    const { io, out, err } = capture();
    const stdin = [
      { technicalDomain: 'dav.example.org', domains: ['example.org'], addresses: {} },
      { id: 'b', name: 'example.org', dnsZoneFile: 'example.org. IN MX 10 dav.example.org.\n' },
    ]
      .map((l) => JSON.stringify(l))
      .join('\n');
    const code = await runAdmin(['mail-dns'], {}, { ...io, stdin: () => Promise.resolve(stdin) });
    expect(code).toBe(0);
    expect(out.join('\n')).toContain('example.org. IN MX 10 dav.example.org.');
    // Clés DKIM créées par une tâche de Stalwart après son démarrage : à relancer, pas une erreur.
    expect(err.join('\n')).toMatch(/example\.org.*DKIM/);
  });
});
