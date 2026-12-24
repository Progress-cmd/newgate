import { describe, expect, it } from 'vitest';
import {
  rememberReauth,
  takeResumedPassword,
  takeResumedRedirect,
  takeReturnPath,
} from './reauth.ts';
import { memoryStorage } from '../test-support.tsx';

describe('reauthentication round trip', () => {
  it('gives the return path, then the password to resume, once', () => {
    const storage = memoryStorage();
    rememberReauth(
      storage,
      { returnTo: '/sync', appPassword: { label: 'Téléphone', profile: 'mail' } },
      1_000,
    );
    expect(takeReturnPath(storage)).toBe('/sync');
    expect(takeResumedPassword(storage, 2_000)).toEqual({
      label: 'Téléphone',
      profile: 'mail',
    });
    expect(takeResumedPassword(storage, 2_000)).toBeNull();
    expect(takeReturnPath(storage)).toBeNull();
  });

  it('forgets a password older than 10 minutes', () => {
    const storage = memoryStorage();
    rememberReauth(
      storage,
      { returnTo: '/sync', appPassword: { label: 'Téléphone', profile: 'mail' } },
      0,
    );
    takeReturnPath(storage);
    expect(takeResumedPassword(storage, 10 * 60_000 + 1)).toBeNull();
  });

  it('gives a redirect back to its own page only, once', () => {
    const storage = memoryStorage();
    const redirect = { address: 'a@un.test', destination: 'b@deux.test', keepCopy: false };
    rememberReauth(storage, { returnTo: '/mail/addresses', redirect }, 1_000);
    expect(takeResumedRedirect(storage, 2_000)).toBeNull();
    rememberReauth(storage, { returnTo: '/mail/addresses', redirect }, 1_000);
    expect(takeReturnPath(storage)).toBe('/mail/addresses');
    expect(takeResumedPassword(storage, 2_000)).toBeNull();
    expect(takeResumedRedirect(storage, 2_000)).toEqual(redirect);
    expect(takeResumedRedirect(storage, 2_000)).toBeNull();
  });

  it('resumes nothing without the return from the sign-in page', () => {
    const storage = memoryStorage();
    rememberReauth(
      storage,
      { returnTo: '/sync', appPassword: { label: 'Téléphone', profile: 'mail' } },
      0,
    );
    expect(takeResumedPassword(storage, 1)).toBeNull();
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
    expect(takeResumedPassword(storage, 0)).toBeNull();
  });

  it('resumes nothing for an unknown profile', () => {
    const storage = memoryStorage();
    storage.setItem(
      'newgate.reauth',
      JSON.stringify({ returnTo: '', at: 0, appPassword: { label: 'x', profile: 'jmap' } }),
    );
    expect(takeResumedPassword(storage, 1)).toBeNull();
  });
});
