import { MAIL_APP_PERMISSIONS } from '@newgate/testing';
import { describe, expect, it } from 'vitest';
import { APP_PASSWORD_PERMISSIONS } from './mail.ts';

describe('APP_PASSWORD_PERMISSIONS (D-75)', () => {
  it('gives the mail profile exactly what the Stalwart contract tests exercise', () => {
    expect([...APP_PASSWORD_PERMISSIONS.mail].sort()).toEqual([...MAIL_APP_PERMISSIONS].sort());
  });

  it('shares nothing but signing in between the two profiles, and opens no forbidden protocol', () => {
    const { dav, mail } = APP_PASSWORD_PERMISSIONS;
    expect(dav.filter((p) => mail.includes(p))).toEqual(['authenticate']);
    for (const permission of [...dav, ...mail]) {
      expect(permission).not.toMatch(/^(jmap|pop3|sieve|imapAcl|imap(Set|Delete|My)Acl|sys)/i);
    }
  });
});
