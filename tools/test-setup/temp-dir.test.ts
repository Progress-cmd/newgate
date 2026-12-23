import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import setup from './temp-dir.ts';

test('every temporary directory of a run disappears with it, and nothing else', () => {
  const outside = tmpdir();
  const neighbour = mkdtempSync(join(outside, 'ng-neighbour-'));
  const teardown = setup();
  const run = tmpdir();
  expect(dirname(run)).toBe(outside);
  expect(basename(run)).toMatch(/^newgate-tools-/);
  mkdtempSync(join(run, 'ng-left-'));

  teardown();
  expect(existsSync(run)).toBe(false);
  expect(existsSync(neighbour)).toBe(true);
  expect(tmpdir()).toBe(outside);
});
