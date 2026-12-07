import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { violatedRules } from './check.ts';

const fixtures = join(import.meta.dirname, 'fixtures');

describe('module boundaries', () => {
  it.each([
    ['ok', []],
    ['deep-import', ['no-deep-module-import']],
    ['layer-up', ['layer-order']],
    ['same-layer', ['layer-order']],
    ['unknown-module', ['unknown-module']],
    ['domain-infra', ['domain-purity']],
    ['domain-npm', ['domain-purity']],
    ['package-to-module', ['packages-not-modules']],
    ['web-to-backend', ['web-not-backend']],
    ['ui-to-backend', ['web-not-backend']],
  ])('fixture %s reports %j', async (fixture, expected) => {
    const dir = join(fixtures, fixture);
    expect(existsSync(dir)).toBe(true);
    expect(await violatedRules(dir)).toEqual(expected);
  });
});
