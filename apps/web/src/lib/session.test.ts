import { describe, expect, it, vi } from 'vitest';
import type { Auth, AuthUser } from './auth.ts';
import { createSessionStore } from './session.ts';

const ALICE: AuthUser = { accessToken: 'a1', idToken: 'id', profile: { sub: 'kc-alice' } };

function fakeAuth() {
  let current: AuthUser | null = null;
  const listeners = new Set<(user: AuthUser | null) => void>();
  const emit = (user: AuthUser | null) => {
    current = user;
    for (const listener of listeners) listener(user);
  };
  const auth: Auth = {
    restore: vi.fn(() => {
      emit(ALICE);
      return Promise.resolve(ALICE);
    }),
    reauthenticate: vi.fn(() => Promise.resolve()),
    login: vi.fn(() => Promise.resolve()),
    completeLogin: vi.fn(() => Promise.resolve(ALICE)),
    renew: vi.fn(() => Promise.resolve(current)),
    discard: vi.fn(() => {
      emit(null);
      return Promise.resolve();
    }),
    logout: vi.fn(() => Promise.resolve()),
    current: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { auth, emit };
}

describe('session store', () => {
  it('a renewal while signed in updates the user', async () => {
    const { auth, emit } = fakeAuth();
    const session = createSessionStore(auth);
    await session.start('/');
    emit({ ...ALICE, accessToken: 'a2' });
    expect(session.getState()).toEqual({
      status: 'authenticated',
      user: { ...ALICE, accessToken: 'a2' },
    });
  });

  it('expire is terminal: a later renewal does not bring the shell back', async () => {
    const { auth, emit } = fakeAuth();
    const session = createSessionStore(auth);
    await session.start('/');
    session.expire('session_expired');
    expect(auth.discard).toHaveBeenCalledOnce();
    expect(session.getState()).toEqual({ status: 'anonymous', reason: 'session_expired' });
    emit({ ...ALICE, accessToken: 'late-renewal' });
    expect(session.getState()).toEqual({ status: 'anonymous', reason: 'session_expired' });
  });

  it('a rejected session keeps its own reason', async () => {
    const { auth } = fakeAuth();
    const session = createSessionStore(auth);
    await session.start('/');
    session.expire('session_rejected');
    expect(session.getState()).toEqual({ status: 'anonymous', reason: 'session_rejected' });
  });

  it('starts only once', async () => {
    const { auth } = fakeAuth();
    const session = createSessionStore(auth);
    await Promise.all([session.start('/'), session.start('/')]);
    expect(auth.restore).toHaveBeenCalledOnce();
  });
});
