import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConfigError, loadConfig } from './config.ts';

const schema = z.object({ PORT: z.coerce.number().int(), DATABASE_URL: z.url() });

describe('loadConfig', () => {
  it('parses and coerces', () => {
    expect(loadConfig(schema, { PORT: '8080', DATABASE_URL: 'postgres://h/db' })).toEqual({
      PORT: 8080,
      DATABASE_URL: 'postgres://h/db',
    });
  });

  it('reports missing keys', () => {
    let error: unknown;
    try {
      loadConfig(schema, { PORT: '1' });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).issues.map((i) => i.key)).toEqual(['DATABASE_URL']);
  });

  it('never echoes values', () => {
    let error: unknown;
    try {
      loadConfig(schema, { PORT: 'abc', DATABASE_URL: 'not a url s3cr3t-value' });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    const { message, issues } = error as ConfigError;
    for (const text of [message, JSON.stringify(issues)]) {
      expect(text).not.toContain('s3cr3t-value');
      expect(text).not.toContain('abc');
    }
  });
});
