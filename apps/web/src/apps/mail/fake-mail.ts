// Faux serveur de mail pour les tests : des messages rangés dans des dossiers, avec les règles de l'API.
import { vi } from 'vitest';
import {
  type ApiClient,
  ApiError,
  type Contact,
  type Mailbox,
  type MailMessage,
  type MailRedirect,
  type MessageSummary,
  type OwnAddresses,
  type RedirectRequest,
} from '../../lib/api.ts';

const without = <T extends object, K extends keyof T>(from: T, ...keys: K[]): Omit<T, K> => {
  const copy = { ...from };
  for (const key of keys) Reflect.deleteProperty(copy, key);
  return copy;
};

export interface FakeMessage extends MessageSummary {
  text: string;
}

const ME = { name: 'Alice Acme', email: 'alice@newgate.localhost' };

export function fakeMail(count = 5) {
  const boxes: Mailbox[] = (['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash'] as const).map(
    (role) => ({ id: role, role, name: role, total: 0, unread: 0 }),
  );
  boxes.push({ id: 'pro', role: null, name: 'Projets', total: 0, unread: 0 });
  const messages = new Map<string, FakeMessage>();
  const add = (over: Partial<FakeMessage> & { id: string }) => {
    messages.set(over.id, {
      mailboxIds: ['inbox'],
      from: [{ name: 'Bob Globex', email: 'bob@autre.test' }],
      to: [ME],
      subject: `Sujet ${over.id}`,
      preview: `Aperçu ${over.id}`,
      text: `Texte de ${over.id}`,
      receivedAt: `2026-12-${String(30 - messages.size).padStart(2, '0')}T10:00:00Z`,
      seen: true,
      flagged: false,
      answered: false,
      draft: false,
      hasAttachment: false,
      ...over,
    });
  };
  for (let i = 1; i <= count; i++) add({ id: `m${String(i)}` });

  const found = (id: string) => {
    const message = messages.get(id);
    if (message === undefined) throw new ApiError(404, '/problems/not-found');
    return message;
  };
  const own = (id: string) => {
    const box = boxes.find((b) => b.id === id);
    if (box === undefined) throw new ApiError(404, '/problems/not-found');
    if (box.role !== null) throw new ApiError(409, '/problems/mailbox-protected');
    return box;
  };
  /** Une réponse part après la demande, comme en vrai. */
  const later = async <T>(answer: () => T): Promise<T> => {
    await Promise.resolve();
    return answer();
  };
  const contacts: Contact[] = [];
  const addresses: OwnAddresses = {
    items: [{ id: null, address: ME.email, state: 'active', redirect: null }],
    domains: ['newgate.localhost', 'asso.test'],
  };
  const redirected = (id: string) => {
    const item = addresses.items.find(({ redirect }) => redirect?.id === id);
    if (item?.redirect == null) throw new ApiError(404, '/problems/not-found');
    return { item, redirect: item.redirect };
  };
  /** Code que reçoit toute destination. */
  const CODE = '12345678';

  const api = {
    listMailboxes: vi.fn(() =>
      later(() =>
        boxes.map((box) => {
          const inside = [...messages.values()].filter((m) => m.mailboxIds.includes(box.id));
          return { ...box, total: inside.length, unread: inside.filter((m) => !m.seen).length };
        }),
      ),
    ),
    createMailbox: vi.fn((name: string) =>
      later(() => {
        if (boxes.some((b) => b.name === name)) {
          throw new ApiError(409, '/problems/mailbox-name-taken');
        }
        const box = { id: `n${String(boxes.length)}`, role: null, name, total: 0, unread: 0 };
        boxes.push(box);
        return box;
      }),
    ),
    renameMailbox: vi.fn((id: string, name: string) =>
      later(() => {
        own(id).name = name;
      }),
    ),
    deleteMailbox: vi.fn((id: string) =>
      later(() => {
        const box = own(id);
        if ([...messages.values()].some((m) => m.mailboxIds.includes(id))) {
          throw new ApiError(409, '/problems/mailbox-not-empty');
        }
        boxes.splice(boxes.indexOf(box), 1);
      }),
    ),
    listMessages: vi.fn(({ mailboxId, q, filter }: Parameters<ApiClient['listMessages']>[0]) =>
      later(() => ({
        items: [...messages.values()]
          .filter((m) =>
            mailboxId === undefined
              ? m.mailboxIds.some((id) => id !== 'trash' && id !== 'junk')
              : m.mailboxIds.includes(mailboxId),
          )
          .filter((m) => q === undefined || `${m.subject} ${m.text}`.includes(q))
          .filter((m) => filter !== 'unread' || !m.seen)
          .filter((m) => filter !== 'flagged' || m.flagged)
          .filter((m) => filter !== 'attachment' || m.hasAttachment)
          .map((message) => without(message, 'text'))
          .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)),
        next: null as string | null,
      })),
    ),
    getMessage: vi.fn((id: string) =>
      later((): MailMessage => {
        const message = found(id);
        return {
          ...without(message, 'receivedAt', 'preview', 'hasAttachment'),
          ...{ senderVerified: true, cc: [], bcc: [], date: message.receivedAt, attachments: [] },
          ...{ textTruncated: false, hasHtml: false, html: null },
        };
      }),
    ),
    updateMessage: vi.fn((id: string, changes: Parameters<ApiClient['updateMessage']>[1]) =>
      later(() => {
        const { mailboxId, from, mailboxIds, ...marks } = changes;
        const message = found(id);
        const whole = from === undefined || mailboxId === 'trash' || mailboxId === 'junk';
        const kept = message.mailboxIds.filter(
          (box) => !whole && ![from, mailboxId, 'trash', 'junk'].includes(box),
        );
        Object.assign(message, marks, {
          ...(mailboxId === undefined ? {} : { mailboxIds: [...kept, mailboxId] }),
          ...(mailboxIds === undefined ? {} : { mailboxIds }),
        });
      }),
    ),
    deleteMessage: vi.fn((id: string, opts?: { permanent?: boolean }) =>
      later(() => {
        const message = found(id);
        if (!message.mailboxIds.includes('trash')) message.mailboxIds = ['trash'];
        else if (opts?.permanent === true) messages.delete(id);
      }),
    ),
    listOwnAddresses: vi.fn(() => later(() => structuredClone(addresses))),
    createOwnAddress: vi.fn((address: string) =>
      later(() => {
        const mine = addresses.items.find((item) => item.address === address);
        if (mine !== undefined) mine.state = 'active';
        else if (address.startsWith('admin@')) {
          throw new ApiError(409, '/problems/address-unavailable');
        } else
          addresses.items.push({ id: `a-${address}`, address, state: 'active', redirect: null });
      }),
    ),
    retireOwnAddress: vi.fn((id: string) =>
      later(() => {
        const item = addresses.items.find((candidate) => candidate.id === id);
        if (item === undefined) throw new ApiError(404, '/problems/not-found');
        if (item.redirect?.state === 'active') {
          throw new ApiError(409, '/problems/address-redirected');
        }
        Object.assign(item, { state: 'retired', redirect: null });
      }),
    ),
    requestRedirect: vi.fn(({ address, destination, keepCopy }: RedirectRequest) =>
      later((): MailRedirect => {
        const item = addresses.items.find((candidate) => candidate.address === address);
        if (item === undefined) throw new ApiError(404, '/problems/not-found');
        const same = item.redirect?.state === 'active' && item.redirect.destination === destination;
        item.redirect =
          same && item.redirect !== null
            ? { ...item.redirect, keepCopy }
            : { id: `r-${address}`, destination, keepCopy, state: 'pending' };
        return { ...item.redirect };
      }),
    ),
    confirmRedirect: vi.fn((id: string, code: string) =>
      later((): MailRedirect => {
        const { redirect } = redirected(id);
        if (code !== CODE) throw new ApiError(409, '/problems/redirect-code');
        redirect.state = 'active';
        return { ...redirect };
      }),
    ),
    stopRedirect: vi.fn((id: string) =>
      later(() => {
        redirected(id).item.redirect = null;
      }),
    ),
    listMailIdentities: vi.fn(() => later(() => [{ id: 'i1', ...ME }])),
    listContacts: vi.fn(({ query = '' }: { query?: string }) =>
      later(() => ({
        items: contacts.filter((c) =>
          JSON.stringify(c).toLowerCase().includes(query.toLowerCase()),
        ),
        next: null,
      })),
    ),
  } satisfies Partial<ApiClient>;
  return { api, messages, boxes, contacts, addresses, add };
}
