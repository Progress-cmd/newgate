import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from './logger.ts';

function memoryStream(): { stream: Writable; lines: () => string[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      chunks.push(chunk.toString());
      cb();
    },
  });
  return { stream, lines: () => chunks.join('').split('\n').filter(Boolean) };
}

describe('createLogger', () => {
  it('redacts sensitive fields', () => {
    const mem = memoryStream();
    const log = createLogger({ name: 'test', destination: mem.stream });
    log.info({
      password: 'p1',
      token: 't1',
      authorization: 'Bearer x1',
      nested: { secret: 's1' },
      req: { headers: { cookie: 'c1' } },
    });
    const out = mem.lines().join('\n');
    for (const value of ['p1', 't1', 'x1', 's1', 'c1']) expect(out).not.toContain(value);
    expect(out).toContain('[REDACTED]');
  });

  it('includes name', () => {
    const mem = memoryStream();
    createLogger({ name: 'test', destination: mem.stream }).info('hello');
    const line = JSON.parse(mem.lines()[0] ?? '{}') as { name?: string };
    expect(line.name).toBe('test');
  });
});
