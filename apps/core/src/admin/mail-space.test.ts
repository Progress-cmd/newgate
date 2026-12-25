import { describe, expect, it } from 'vitest';
import { UsageError } from './errors.ts';
import { mailSpace } from './mail-space.ts';

const GB = 1_000_000_000;
const boxes = [
  { userId: 'u-dora', address: 'dora@example.org', usedBytes: 21 * GB },
  { userId: 'u-bob', address: null, usedBytes: 1_500_000 },
];

function run(alertGb?: string, spaces = boxes) {
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
  return { code: mailSpace(spaces, alertGb, io), out: out.join('\n'), err: err.join('\n') };
}

describe('admin mail-space (D-119)', () => {
  it('shows who takes how much, and the total', () => {
    const { code, out } = run();
    expect(code).toBe(0);
    expect(out.split('\n')).toEqual([
      '21 Go  u-dora  dora@example.org',
      '1,5 Mo  u-bob  (sans adresse)',
      '21 Go en tout, 2 boîtes',
    ]);
  });

  it('counts the mailboxes over the threshold, code 2, and names nobody', () => {
    const { code, out, err } = run('20');
    expect(code).toBe(2);
    expect(err).toContain('1 boîte');
    expect(out + err).not.toMatch(/dora|bob/);
    expect(run('21').code).toBe(0);
    expect(run('22').out).toBe('');
  });

  it.each(['0', '-1', 'vingt', '1.5', ''])('refuses the threshold « %s »', (value) => {
    expect(() => run(value)).toThrow(UsageError);
  });
});
