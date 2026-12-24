import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { parseInstance } from '../instance.ts';
import { exampleInstance, exampleMailInstance } from './fixtures.ts';
import { renderMailAddresses } from './mail-addresses.ts';
import { loadTemplates, renderStack } from './render.ts';

const instance = parseInstance(
  exampleMailInstance({
    domains: { primary: 'example.org', secondary: ['ancien.example.org'] },
    addresses: { francis: ['francis@example.org', 'francis@ancien.example.org'] },
    outbound: { mode: 'direct' },
  }),
);

const coreEnv = (i: typeof instance) => {
  const files = renderStack(
    i,
    {
      commit: 'a'.repeat(40),
      digests: { core: 'sha256:a', worker: 'sha256:b', web: 'sha256:c', stalwart: 'sha256:d' },
    },
    '2026-12-12',
    loadTemplates(),
  );
  const compose = parse(files['compose.yaml']) as {
    services: { core: { environment: Record<string, string> } };
  };
  return compose.services.core.environment;
};

describe('mail-addresses.json (D-74)', () => {
  it('holds the domains, the primary one first, and the addresses, on a single line', () => {
    const text = renderMailAddresses(instance);
    expect(text.trimEnd()).not.toContain('\n');
    expect(JSON.parse(text)).toEqual({
      technicalDomain: instance.hosts.dav,
      mailHost: 'newgate-mail.example.org',
      domains: ['example.org', 'ancien.example.org'],
      addresses: { francis: ['francis@example.org', 'francis@ancien.example.org'] },
    });
  });

  it('is empty without a mail section', () => {
    expect(renderMailAddresses(parseInstance(exampleInstance()))).toBe('{}\n');
  });

  it('gives core the mail domains in the same order, and nothing without mail', () => {
    expect(coreEnv(instance).NEWGATE_MAIL_DOMAINS).toBe('example.org,ancien.example.org');
    expect(coreEnv(parseInstance(exampleInstance()))).not.toHaveProperty('NEWGATE_MAIL_DOMAINS');
  });

  it('opens the creation of addresses to the listed tenants only, and names those it must not touch (D-105)', () => {
    expect(coreEnv(instance)).toMatchObject({
      NEWGATE_MAIL_OPEN_TO: '',
      NEWGATE_MAIL_MANAGED_ADDRESSES: 'francis@example.org,francis@ancien.example.org',
    });
    const tenant = '0190c3d2-0000-7000-8000-0000000000aa';
    const open = (openTo: string[]) =>
      parseInstance(
        exampleMailInstance({
          domains: { primary: 'example.org' },
          addresses: {},
          openTo,
          outbound: { mode: 'direct' },
        }),
      );
    expect(coreEnv(open([tenant.toUpperCase()])).NEWGATE_MAIL_OPEN_TO).toBe(tenant);
    expect(JSON.parse(renderMailAddresses(open([tenant])))).toMatchObject({ serviceMail: true });
    expect(() => open(['acme'])).toThrow(/identifiant de tenant attendu/);
  });
});
