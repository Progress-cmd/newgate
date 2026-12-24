import { describe, expect, it } from 'vitest';
import { UploadBudgetError } from '../domain/errors.ts';
import { createByteBudget } from './budget.ts';

describe('createByteBudget', () => {
  it('counts per person, over a sliding hour, and counts nothing when it refuses', () => {
    let now = 0;
    const budget = createByteBudget(100, () => now);
    budget.take('a', 60);
    expect(() => {
      budget.take('a', 41);
    }).toThrow(UploadBudgetError);
    budget.take('b', 100);
    now = 30 * 60_000;
    budget.take('a', 40);
    now = 60 * 60_000 + 1;
    budget.take('a', 60);
    expect(() => {
      budget.take('a', 1);
    }).toThrow(UploadBudgetError);
  });
});
