import { describe, expect, it } from 'vitest';
import { ForbiddenCallError } from './errors.ts';
import { CAPABILITIES, guardCalls } from './calls.ts';

const ACCOUNT = 'b';

describe('guardCalls', () => {
  it('sets the account of every call from the token, never from the caller', () => {
    const calls = guardCalls(
      'calendars',
      [CAPABILITIES.core, CAPABILITIES.calendars],
      [
        ['Calendar/get', { ids: null }, 'c'],
        ['CalendarEvent/query', { filter: {} }, 'q'],
      ],
      ACCOUNT,
    );
    expect(calls.map(([, args]) => args.accountId)).toEqual([ACCOUNT, ACCOUNT]);
  });

  it('accepts a call that names the caller’s own account', () => {
    const [call] = guardCalls(
      'contacts',
      [CAPABILITIES.core, CAPABILITIES.contacts],
      [['ContactCard/get', { accountId: ACCOUNT, ids: null }, 'g']],
      ACCOUNT,
    );
    expect(call?.[1].accountId).toBe(ACCOUNT);
  });

  it.each([
    ['accountId', { accountId: 'x' }],
    ['fromAccountId', { fromAccountId: 'x' }],
    ['toAccountId', { toAccountId: 'x' }],
  ])('refuses a call that names another account in %s', (_key, args) => {
    expect(() =>
      guardCalls(
        'calendars',
        [CAPABILITIES.core, CAPABILITIES.calendars],
        [['CalendarEvent/get', { ...args, ids: null }, 'e']],
        ACCOUNT,
      ),
    ).toThrow(ForbiddenCallError);
  });

  it.each([
    ['calendars', 'ContactCard/get'],
    ['contacts', 'CalendarEvent/get'],
    ['calendars', 'Principal/query'],
    ['calendars', 'Principal/getAvailability'],
    ['calendars', 'CalendarEvent/copy'],
    ['calendars', 'CalendarEventNotification/get'],
    ['calendars', 'ParticipantIdentity/set'],
    ['contacts', 'ContactCard/copy'],
    ['security', 'x:ApiKey/set'],
    ['security', 'x:Account/get'],
    ['calendars', 'Core/echo'],
  ] as const)('refuses %s → %s before sending (T17)', (scope, method) => {
    expect(() => guardCalls(scope, [CAPABILITIES.core], [[method, {}, 'm']], ACCOUNT)).toThrow(
      ForbiddenCallError,
    );
  });

  it('refuses a capability outside the scope', () => {
    expect(() =>
      guardCalls(
        'calendars',
        [CAPABILITIES.core, CAPABILITIES.calendars, 'urn:ietf:params:jmap:principals'],
        [['Calendar/get', {}, 'c']],
        ACCOUNT,
      ),
    ).toThrow(ForbiddenCallError);
  });

  it('refuses malformed calls and empty or oversized batches', () => {
    const using = [CAPABILITIES.core, CAPABILITIES.calendars];
    expect(() => guardCalls('calendars', using, [['Calendar/get', null, 'c']], ACCOUNT)).toThrow(
      ForbiddenCallError,
    );
    expect(() => guardCalls('calendars', using, [['Calendar/get', {}]], ACCOUNT)).toThrow(
      ForbiddenCallError,
    );
    expect(() => guardCalls('calendars', using, [], ACCOUNT)).toThrow(ForbiddenCallError);
    const many = Array.from({ length: 17 }, (_, i) => ['Calendar/get', {}, `c${String(i)}`]);
    expect(() => guardCalls('calendars', using, many, ACCOUNT)).toThrow(ForbiddenCallError);
  });

  it('never lets a set create a shared calendar or address book (T3)', () => {
    const calendars = [CAPABILITIES.core, CAPABILITIES.calendars];
    expect(() =>
      guardCalls(
        'calendars',
        calendars,
        [['Calendar/set', { update: { a: { shareWith: { x: { mayRead: true } } } } }, 's']],
        ACCOUNT,
      ),
    ).toThrow(ForbiddenCallError);
    expect(() =>
      guardCalls(
        'contacts',
        [CAPABILITIES.core, CAPABILITIES.contacts],
        [['AddressBook/set', { create: { a: { name: 'x', 'shareWith/x': {} } } }, 's']],
        ACCOUNT,
      ),
    ).toThrow(ForbiddenCallError);
  });

  it('never lets an event be sent to its participants (T2)', () => {
    const [call] = guardCalls(
      'calendars',
      [CAPABILITIES.core, CAPABILITIES.calendars],
      [['CalendarEvent/set', { sendSchedulingMessages: true, create: {} }, 's']],
      ACCOUNT,
    );
    expect(call?.[1].sendSchedulingMessages).toBe(false);
  });

  describe('mail scope (D-76)', () => {
    const using = [CAPABILITIES.core, CAPABILITIES.mail, CAPABILITIES.submission];
    const guard = (...call: [string, Record<string, unknown>]) =>
      guardCalls('mail', using, [[...call, 'c']], ACCOUNT);

    it('opens mailboxes, messages, identities and submission on the own account', () => {
      for (const method of [
        'Mailbox/get',
        'Mailbox/set',
        'Email/query',
        'Email/get',
        'Email/set',
        'Email/import',
        'Thread/get',
        'SearchSnippet/get',
        'Identity/get',
        'EmailSubmission/set',
      ]) {
        expect(guard(method, {})[0]?.[1].accountId, method).toBe(ACCOUNT);
      }
    });

    it('never opens copies between accounts, identities in writing, nor vacation and Sieve', () => {
      for (const method of [
        'Email/copy',
        'Identity/set',
        'VacationResponse/set',
        'SieveScript/set',
        'Principal/get',
        'Blob/copy',
        'PushSubscription/set',
      ]) {
        expect(() => guard(method, {}), method).toThrow(ForbiddenCallError);
      }
    });

    it('refuses another account, written or taken from an earlier result', () => {
      const reference = { resultOf: 'a', name: 'Mailbox/get', path: '/accountId' };
      for (const args of [
        { accountId: 'other' },
        { fromAccountId: 'other' },
        { '#accountId': reference },
        { '#fromAccountId': reference },
        { '#toAccountId': reference },
      ]) {
        expect(() => guard('Email/get', args), JSON.stringify(args)).toThrow(ForbiddenCallError);
      }
    });

    it('never shares a mailbox', () => {
      for (const args of [
        { create: { a: { name: 'x', shareWith: { b: { mayRead: true } } } } },
        { update: { a: { 'shareWith/b': { mayRead: true } } } },
      ]) {
        expect(() => guard('Mailbox/set', args)).toThrow(ForbiddenCallError);
      }
    });
  });
});
