import { describe, expect, it } from 'vitest';
import {
  assertModuleName,
  InvalidModuleNameError,
  moduleRole,
  moduleSchema,
} from './identifiers.ts';

describe('assertModuleName', () => {
  it.each(['drive', 'ai', 'module_2'])('accepts %s', (name) => {
    expect(() => {
      assertModuleName(name);
    }).not.toThrow();
  });

  it.each([
    'Drive',
    'a',
    '2drive',
    'drive;drop',
    'x".y',
    'a'.repeat(32),
    'public',
    'information_schema',
    'pg_x',
    'newgate_admin',
  ])('rejects %s', (name) => {
    expect(() => {
      assertModuleName(name);
    }).toThrow(InvalidModuleNameError);
  });

  it('derives role and schema names', () => {
    expect(moduleRole('drive')).toBe('ng_drive');
    expect(moduleSchema('drive')).toBe('drive');
  });
});
