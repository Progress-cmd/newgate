// @vitest-environment node
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { z } from './zod.ts';

it('is set never to use eval, and is the only way to zod', () => {
  expect(z.config().jitless).toBe(true);
  const src = join(import.meta.dirname, '..');
  const others = globSync('**/*.{ts,tsx}', { cwd: src }).filter(
    (file) =>
      !/\.test\.tsx?$/.test(file) &&
      file !== join('lib', 'zod.ts') &&
      /from 'zod[/']/.test(readFileSync(join(src, file), 'utf8')),
  );
  expect(others).toEqual([]);
});
