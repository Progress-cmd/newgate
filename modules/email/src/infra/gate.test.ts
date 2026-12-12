import { describe, expect, it } from 'vitest';
import { BusyError } from '../domain/errors.ts';
import { createGate } from './gate.ts';

/** Tâche qui attend qu'on la laisse finir. */
function pending() {
  let finish: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { done, finish };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('gate', () => {
  it('runs one task per user, and a few in all', async () => {
    const gate = createGate({ slots: 2, perUser: 8 });
    const started: string[] = [];
    const held = new Map<string, () => void>();
    const enter = (user: string, name: string) =>
      gate.run(user, () => {
        const { done, finish } = pending();
        started.push(name);
        held.set(name, finish);
        return done;
      });
    const all = [
      enter('alice', 'a1'),
      enter('alice', 'a2'),
      enter('bob', 'b1'),
      enter('eve', 'e1'),
    ];
    await settle();
    // Les demandes d'Alice ne font attendre ni Bob, ni Eve derrière les siennes.
    expect(started).toEqual(['a1', 'b1']);
    held.get('b1')?.();
    await settle();
    expect(started).toEqual(['a1', 'b1', 'e1']);
    held.get('a1')?.();
    await settle();
    expect(started).toEqual(['a1', 'b1', 'e1', 'a2']);
    held.get('e1')?.();
    held.get('a2')?.();
    await Promise.all(all);
  });

  it('refuses a user who already has too many waiting, without bothering the others', async () => {
    const gate = createGate({ slots: 1, perUser: 2 });
    const { done, finish } = pending();
    const all = [gate.run('alice', () => done), gate.run('alice', () => done)];
    await expect(gate.run('alice', () => done)).rejects.toBeInstanceOf(BusyError);
    const bob = gate.run('bob', () => Promise.resolve('bob'));
    finish();
    await Promise.all(all);
    expect(await bob).toBe('bob');
    expect(await gate.run('alice', () => Promise.resolve('encore'))).toBe('encore');
  });

  it('frees the place of a task that fails', async () => {
    const gate = createGate({ slots: 1, perUser: 1 });
    await expect(gate.run('a', () => Promise.reject(new Error('non')))).rejects.toThrow('non');
    expect(await gate.run('a', () => Promise.resolve(1))).toBe(1);
  });
});
