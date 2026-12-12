import { describe, expect, it } from 'vitest';
import { limitedCommand, limitsFor } from './limits.ts';

describe('limitsFor', () => {
  it('keeps 10 % of the processors and of the memory still available for the rest of the machine', () => {
    const limits = limitsFor({ cores: 20, availableMb: 10_000 });
    expect(limits.cpuQuotaPercent).toBe(1800);
    expect(limits.memoryMb).toBe(9000);
  });

  it('never starts more test workers than the processors or the memory can hold', () => {
    const tightMemory = limitsFor({ cores: 22, availableMb: 4000 });
    expect(tightMemory.packages * tightMemory.workers * 400).toBeLessThanOrEqual(3600);
    const fewCores = limitsFor({ cores: 4, availableMb: 32_000 });
    expect(fewCores.packages * fewCores.workers).toBeLessThanOrEqual(3);
  });

  it('still runs on a tiny or busy machine', () => {
    expect(limitsFor({ cores: 1, availableMb: 300 })).toMatchObject({ packages: 1, workers: 1 });
  });
});

describe('limitedCommand', () => {
  const limits = limitsFor({ cores: 20, availableMb: 10_000 });

  it('wraps the command in a systemd scope with the quota, without swap', () => {
    const { file, args, env } = limitedCommand('turbo run test', ['--force'], limits, true);
    expect(file).toBe('systemd-run');
    expect(args).toEqual(
      expect.arrayContaining(['--user', '--scope', 'CPUQuota=1800%', 'MemoryMax=9000M']),
    );
    expect(args).toContain('MemorySwapMax=0');
    expect(args.slice(-5)).toEqual(['sh', '-c', 'turbo run test "$@"', 'sh', '--force']);
    expect(env).toEqual({
      NEWGATE_LIMITED: '1',
      TURBO_CONCURRENCY: String(limits.packages),
      VITEST_MAX_WORKERS: String(limits.workers),
    });
  });

  it('only bounds the parallelism where systemd is missing', () => {
    const { file, args, env } = limitedCommand('turbo run test', [], limits, false);
    expect([file, ...args]).toEqual(['sh', '-c', 'turbo run test "$@"', 'sh']);
    expect(env.VITEST_MAX_WORKERS).toBe(String(limits.workers));
  });
});
