// CLI d'administration (image core) : usage, et variables manquantes nommées sans leur valeur.
import { describe, expect, it } from 'vitest';
import { runAdmin } from './cli.ts';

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
});
