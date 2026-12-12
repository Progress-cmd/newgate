import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTAINER_QUOTA } from './quota.ts';

describe('CONTAINER_QUOTA', () => {
  it('leaves room on a development machine', () => {
    expect(CONTAINER_QUOTA.memory).toBeLessThanOrEqual(1);
    expect(CONTAINER_QUOTA.cpu).toBeLessThanOrEqual(2);
  });

  it('bounds every container that the tests start', () => {
    const unbounded = readdirSync(import.meta.dirname)
      .filter((name) => name.endsWith('.ts') && name !== 'quota.test.ts')
      .filter((name) => {
        const source = readFileSync(join(import.meta.dirname, name), 'utf8');
        const started = source.match(/new (Generic|PostgreSql)Container\(/g)?.length ?? 0;
        const bounded = source.match(/\.withResourcesQuota\(CONTAINER_QUOTA\)/g)?.length ?? 0;
        return started !== bounded;
      });
    expect(unbounded).toEqual([]);
  });
});
