import { describe, expect, it } from 'vitest';
import { evaluateLicenses, type LicensePolicy } from './evaluate.ts';
import { policy } from './policy.ts';

const one = (license: string, p: LicensePolicy = policy, name = 'pkg') =>
  evaluateLicenses([{ name, version: '1.0.0', license }], p).violations.map((v) => v.reason);

describe('evaluateLicenses', () => {
  it.each([
    ['MIT', []],
    ['(MIT OR Apache-2.0)', []],
    ['MIT AND BUSL-1.1', ['denied']],
    ['SSPL-1.0', ['denied']],
    ['BUSL-1.1', ['denied']],
    ['Elastic-2.0', ['denied']],
    ['GPL-2.0-only', ['denied']],
    ['UNKNOWN', ['unknown']],
    ['SEE LICENSE IN LICENSE.txt', ['unknown']],
  ])('%s → %j', (license, expected) => {
    expect(one(license)).toEqual(expected);
  });

  it('accepts a package listed in exceptions', () => {
    const withException: LicensePolicy = {
      ...policy,
      exceptions: [{ name: 'foo', license: 'Custom', justification: 'test' }],
    };
    expect(one('Custom', withException, 'foo')).toEqual([]);
    expect(one('Custom', withException, 'bar')).toEqual(['unknown']);
  });

  it('reports name, version and license of each violation', () => {
    const { violations } = evaluateLicenses(
      [{ name: 'evil', version: '2.0.0', license: 'SSPL-1.0' }],
      policy,
    );
    expect(violations).toEqual([
      { name: 'evil', version: '2.0.0', license: 'SSPL-1.0', reason: 'denied' },
    ]);
  });
});
