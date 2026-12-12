import { describe, expect, it } from 'vitest';
import { draftInput, forwardOf, type ParentMessage, replyOf } from './compose.ts';

const me = [
  { id: 'i1', email: 'alice@un.test' },
  { id: 'i2', email: 'contact@un.test' },
];
const parent = (changes: Partial<ParentMessage> = {}): ParentMessage => ({
  id: 'm1',
  from: [{ name: 'Bob', email: 'bob@un.test' }],
  replyTo: [],
  to: [{ name: null, email: 'alice@un.test' }],
  cc: [],
  subject: 'Devis',
  date: '2026-12-12T13:03:00Z',
  messageId: 'm@un.test',
  inReplyTo: [],
  references: [],
  text: 'Bonjour,\nvoici.',
  attachments: [{ blobId: 'b1', name: 'devis.pdf', type: 'application/pdf', size: 12 }],
  ...changes,
});
const opts = { locale: 'fr', timeZone: 'Europe/Paris', all: false } as const;
const emails = (list: { email: string }[]) => list.map((a) => a.email);

describe('replyOf', () => {
  it('answers the sender, quotes the text and keeps the thread', () => {
    const { draft } = replyOf(parent(), me, opts);
    expect(draft).toMatchObject({
      identityId: 'i1',
      to: [{ name: 'Bob', email: 'bob@un.test' }],
      cc: [],
      subject: 'Re: Devis',
      attachments: [],
      inReplyTo: 'm1',
    });
    expect(draft.text).toBe(
      '\n\nLe 12 décembre 2026 à 14:03, Bob a écrit :\n> Bonjour,\n> voici.\n',
    );
  });

  it('writes the quote in English and in the given time zone', () => {
    const { draft } = replyOf(parent(), me, { ...opts, locale: 'en', timeZone: 'UTC' });
    expect(draft.text).toContain('On 12 December 2026 at 13:03, Bob wrote:\n');
  });

  it('prefers Reply-To, and does not stack the Re: prefix', () => {
    const { draft } = replyOf(
      parent({ replyTo: [{ name: null, email: 'liste@autre.test' }], subject: 'RE: Devis' }),
      me,
      opts,
    );
    expect(emails(draft.to)).toEqual(['liste@autre.test']);
    expect(draft.subject).toBe('RE: Devis');
  });

  it('answers everyone but oneself, whatever the address used, each address once', () => {
    const { draft } = replyOf(
      parent({
        to: [
          { name: null, email: 'Alice@un.test' },
          { name: null, email: 'carol@un.test' },
        ],
        cc: [
          { name: null, email: 'contact@un.test' },
          { name: null, email: 'CAROL@un.test' },
          { name: null, email: 'bob@un.test' },
          { name: null, email: 'dan@un.test' },
        ],
      }),
      me,
      { ...opts, all: true },
    );
    expect(emails(draft.to)).toEqual(['bob@un.test']);
    expect(emails(draft.cc)).toEqual(['carol@un.test', 'dan@un.test']);
  });

  it('answers from the address that received the message', () => {
    const to = [{ name: null, email: 'contact@un.test' }];
    expect(replyOf(parent({ to }), me, opts).draft.identityId).toBe('i2');
  });

  it('continues one’s own sent message towards its recipients', () => {
    const sent = parent({
      from: [{ name: 'Alice', email: 'alice@un.test' }],
      to: [{ name: null, email: 'bob@un.test' }],
    });
    expect(emails(replyOf(sent, me, opts).draft.to)).toEqual(['bob@un.test']);
  });

  it('drops addresses that could not be sent to, so that the draft can be saved', () => {
    const { draft } = replyOf(
      parent({
        from: [
          { name: 'x', email: 'pas une adresse' },
          { name: 'Bob\r\nBcc: z@z.test', email: 'bob@un.test' },
        ],
      }),
      me,
      opts,
    );
    expect(draft.to).toEqual([{ name: 'Bob Bcc: z@z.test', email: 'bob@un.test' }]);
    expect(draftInput.safeParse(draft).success).toBe(true);
  });
});

describe('thread headers (RFC 5322 §3.6.4)', () => {
  it('adds the parent to its references', () => {
    const { headers } = replyOf(parent({ references: ['a@x', 'b@x'] }), me, opts);
    expect(headers).toEqual({ inReplyTo: ['m@un.test'], references: ['a@x', 'b@x', 'm@un.test'] });
  });

  it('falls back on In-Reply-To when the parent has no References', () => {
    const { headers } = replyOf(parent({ inReplyTo: ['a@x'] }), me, opts);
    expect(headers.references).toEqual(['a@x', 'm@un.test']);
  });

  it('keeps the first and the last references of a very long thread', () => {
    const references = Array.from({ length: 300 }, (_, i) => `${String(i)}@x`);
    const { headers } = replyOf(parent({ references }), me, opts);
    expect(headers.references).toHaveLength(50);
    expect(headers.references[0]).toBe('0@x');
    expect(headers.references.at(-1)).toBe('m@un.test');
  });

  it('never copies an identifier that could break a header', () => {
    const { headers } = replyOf(
      parent({ messageId: 'a\r\nBcc: x@x', references: ['ok@x', 'a b@x', '<c@x>'] }),
      me,
      opts,
    );
    expect(headers).toEqual({ inReplyTo: [], references: ['ok@x'] });
  });
});

describe('forwardOf', () => {
  it('keeps the attachments and recalls the original headers', () => {
    const draft = forwardOf(parent(), me, opts);
    expect(draft).toMatchObject({ to: [], cc: [], subject: 'Fwd: Devis' });
    expect(draft.attachments).toEqual([
      { blobId: 'b1', name: 'devis.pdf', type: 'application/pdf', size: 12 },
    ]);
    expect(draft.inReplyTo).toBeUndefined();
    expect(draft.text).toBe(
      [
        '',
        '',
        '---------- Message transféré ----------',
        'De : Bob <bob@un.test>',
        'Date : 12 décembre 2026 à 14:03',
        'Objet : Devis',
        'À : alice@un.test',
        '',
        'Bonjour,',
        'voici.',
      ].join('\n'),
    );
  });
});

describe('draftInput', () => {
  it('refuses header injection in an address, a name, a subject or a file name', () => {
    const ok = { to: [{ name: 'Bob', email: 'bob@un.test' }], subject: 'x', text: 'a\nb' };
    expect(draftInput.safeParse(ok).success).toBe(true);
    const attachment = { blobId: 'b1', name: 'a', type: 'image/png' };
    for (const bad of [
      { to: [{ email: 'bob@un.test\r\nBcc: z@z.test' }] },
      { to: [{ email: 'bob@un.test>, <z@z.test' }] },
      { to: [{ email: 'bob' }] },
      { to: [{ name: 'a\nb', email: 'bob@un.test' }] },
      { subject: 'a\r\nBcc: z@z.test' },
      { attachments: [{ ...attachment, name: 'a\r\nb' }] },
      { attachments: [{ ...attachment, type: 'image/png\r\nx: y' }] },
      { from: 'bob@un.test' },
    ]) {
      expect(draftInput.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
