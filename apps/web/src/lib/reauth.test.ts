import { describe, expect, it } from 'vitest';
import { rememberReauth, takeResumedLabel, takeReturnPath } from './reauth.ts';
import { memoryStorage } from '../test-support.tsx';

describe('reauthentication round trip', () => {
  it('gives the return path, then the label to resume, once', () => {
    const storage = memoryStorage();
    rememberReauth(storage, { returnTo: '/sync', appPasswordLabel: 'Téléphone' }, 1_000);
    expect(takeReturnPath(storage)).toBe('/sync');
    expect(takeResumedLabel(storage, 2_000)).toBe('Téléphone');
    expect(takeResumedLabel(storage, 2_000)).toBeNull();
    expect(takeReturnPath(storage)).toBeNull();
  });

  it('forgets a label older than 10 minutes', () => {
    const storage = memoryStorage();
    rememberReauth(storage, { returnTo: '/sync', appPasswordLabel: 'Téléphone' }, 0);
    takeReturnPath(storage);
    expect(takeResumedLabel(storage, 10 * 60_000 + 1)).toBeNull();
  });

  it('resumes nothing without the return from the sign-in page', () => {
    const storage = memoryStorage();
    rememberReauth(storage, { returnTo: '/sync', appPasswordLabel: 'Téléphone' }, 0);
    expect(takeResumedLabel(storage, 1)).toBeNull();
  });

  it('never returns to another site or a malformed path', () => {
    for (const returnTo of ['//evil.test/x', 'https://evil.test', '/\\evil.test', 'sync']) {
      const storage = memoryStorage();
      rememberReauth(storage, { returnTo }, 0);
      expect(takeReturnPath(storage)).toBeNull();
    }
    const storage = memoryStorage();
    storage.setItem('newgate.reauth', '{not json');
    expect(takeReturnPath(storage)).toBeNull();
    expect(takeResumedLabel(storage, 0)).toBeNull();
  });
});
