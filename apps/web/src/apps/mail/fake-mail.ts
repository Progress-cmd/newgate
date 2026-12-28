// Faux serveur de mail pour les tests : des messages rangés dans des dossiers, avec les règles de l'API.
import { vi } from 'vitest';
import {
  type ApiClient,
  ApiError,
  type CalendarInfo,
  type Contact,
  type ConversationPage,
  type ImportView,
  type InvitationAnswer,
  type InvitationView,
  type ListedMessage,
  type Mailbox,
  type MailMessage,
  type AbsenceRequest,
  type MailAbsence,
  type MailRedirect,
  type MessageSummary,
  type OwnAddresses,
  type ReceivedInvitation,
  type RedirectRequest,
} from '../../lib/api.ts';

const without = <T extends object, K extends keyof T>(from: T, ...keys: K[]): Omit<T, K> => {
  const copy = { ...from };
  for (const key of keys) Reflect.deleteProperty(copy, key);
  return copy;
};

export interface FakeMessage extends MessageSummary {
  text: string;
  /** Échange du message ; absent : il est seul. */
  thread?: string;
  /** Invitation portée par le message : ce qu'en lit le mail, puis l'agenda. */
  invitation?: { file: ReceivedInvitation; view: InvitationView | null };
}

/** Description d'un message dans un lot d'import. */
export interface BatchMessage {
  size: number;
  receivedAt: string;
  mailboxIds: string[];
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
}

const ME = { name: 'Alice Acme', email: 'alice@newgate.localhost' };

export function fakeMail(count = 5) {
  const boxes: Mailbox[] = (['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash'] as const).map(
    (role) => ({
      id: role,
      role,
      name: role,
      parentId: null,
      total: 0,
      unread: 0,
    }),
  );
  boxes.push({ id: 'pro', role: null, name: 'Projets', parentId: null, total: 0, unread: 0 });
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
  const oldestFirst = (list: FakeMessage[]) =>
    list.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  const isSent = (m: FakeMessage) => m.mailboxIds.includes('sent');
  const verified = (m: FakeMessage) => !m.from.some((f) => f.email.includes('faux'));
  /** Messages montrés de l'échange, comme le fait core. */
  const exchange = (of: FakeMessage, folder?: string) =>
    oldestFirst(
      [...messages.values()].filter(
        (m) =>
          (m === of || (of.thread !== undefined && m.thread === of.thread)) &&
          (m === of ||
            m.mailboxIds.includes(folder ?? '') ||
            (!m.draft && m.mailboxIds.some((id) => id !== 'trash' && id !== 'junk'))),
      ),
    );
  const grouping = (list: FakeMessage[], folder: string): ListedMessage[] => {
    const seen = new Set<string>();
    return list.flatMap((m) => {
      const id = m.thread ?? m.id;
      if (seen.has(id)) return [];
      seen.add(id);
      const all = exchange(m, folder);
      const people = new Map(
        all.map((one) => [
          `${one.from[0]?.email ?? ''} ${String(isSent(one))}`,
          { name: null, email: '', ...one.from[0], me: isSent(one) },
        ]),
      );
      return [
        {
          ...without(m, 'text', 'thread', 'invitation'),
          conversation: {
            ...{ id: `t-${id}`, count: all.length, more: false, people: [...people.values()] },
            hasAttachment: all.some((one) => one.hasAttachment),
            members: all
              .filter((one) => one.mailboxIds.includes(folder))
              .map(({ id: member, mailboxIds, seen: read, flagged, draft }) => ({
                ...{ id: member, mailboxIds: [...mailboxIds], seen: read, flagged, draft },
              }))
              .reverse(),
          },
        },
      ];
    });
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
  const absence: MailAbsence = {
    state: 'off',
    firstDay: null,
    lastDay: null,
    subject: '',
    text: '',
    timeZone: null,
  };
  /** Signatures, par adresse. */
  const signatures = new Map<string, string>();
  const imports: ImportView[] = [];
  /** Messages reçus par les imports, dans l'ordre, avec leur texte brut. */
  const received: (BatchMessage & { importId: string; raw: string })[] = [];
  const importOf = (id: string) => {
    const found = imports.find((item) => item.id === id);
    if (found === undefined) throw new ApiError(404, '/problems/not-found');
    return found;
  };
  const prints = new Set<string>();
  /** Code que reçoit toute destination. */
  const CODE = '12345678';

  const calendars: CalendarInfo[] = [{ id: 'c1', name: 'Agenda', color: null, isDefault: true }];
  const invited = (match: (m: FakeMessage) => boolean) => {
    const invitation = [...messages.values()].find(match)?.invitation;
    if (invitation === undefined) throw new ApiError(404, '/problems/not-found');
    return invitation;
  };
  const textOf = async (file: Blob) => {
    // Le Blob de jsdom n'a pas de text(), et Response ne le reconnaît pas.
    const ics = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        resolve(reader.result);
      };
      reader.onerror = () => {
        reject(new Error('blob'));
      };
      reader.readAsText(file);
    });
    return invited((m) => m.invitation?.file.ics === ics);
  };

  const api = {
    getInvitation: vi.fn((id: string) =>
      later(() => structuredClone(found(id).invitation?.file ?? null)),
    ),
    answerInvitation: vi.fn((id: string, answer: InvitationAnswer) =>
      later(() => {
        invited((m) => m.id === id).file.answer = answer;
      }),
    ),
    readInvitation: vi.fn<ApiClient['readInvitation']>(async (file) =>
      structuredClone((await textOf(file)).view),
    ),
    applyInvitation: vi.fn(
      async (file: Blob, options: Parameters<ApiClient['applyInvitation']>[1]) => {
        const { view } = await textOf(file);
        if (view === null) throw new ApiError(409, '/problems/invitation-not-applicable');
        const { answer, calendarId = 'c1' } = options;
        const gone = view.method === 'cancel' || answer === 'declined';
        view.existing = gone
          ? null
          : { eventId: 'e1', calendarId, answer: answer ?? null, state: 'current' };
      },
    ),
    listCalendars: vi.fn(() => later(() => structuredClone(calendars))),
    listMailboxes: vi.fn(() =>
      later(() =>
        boxes.map((box) => {
          const inside = [...messages.values()].filter((m) => m.mailboxIds.includes(box.id));
          return { ...box, total: inside.length, unread: inside.filter((m) => !m.seen).length };
        }),
      ),
    ),
    createMailbox: vi.fn((name: string, parentId?: string) =>
      later(() => {
        if (boxes.some((b) => b.name === name && b.parentId === (parentId ?? null))) {
          throw new ApiError(409, '/problems/mailbox-name-taken');
        }
        const box: Mailbox = {
          id: `n${String(boxes.length)}`,
          role: null,
          name,
          parentId: parentId ?? null,
          total: 0,
          unread: 0,
        };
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
    listMessages: vi.fn(
      ({ mailboxId, q, grouped, ...wanted }: Parameters<ApiClient['listMessages']>[0]) =>
        later(() => {
          const { filters = [], from, to, since = '', before = '9999' } = wanted;
          const about = (people: MessageSummary['from'], text: string | undefined) =>
            text === undefined || people.some((p) => `${p.name ?? ''} ${p.email}`.includes(text));
          const list = [...messages.values()]
            .filter((m) =>
              mailboxId === undefined
                ? m.mailboxIds.some((id) => id !== 'trash' && id !== 'junk')
                : m.mailboxIds.includes(mailboxId),
            )
            .filter((m) => q === undefined || `${m.subject} ${m.text}`.includes(q))
            .filter((m) => about(m.from, from) && about(m.to, to))
            .filter((m) => m.receivedAt >= since && m.receivedAt < before)
            .filter((m) => !filters.includes('unread') || !m.seen)
            .filter((m) => !filters.includes('flagged') || m.flagged)
            .filter((m) => !filters.includes('attachment') || m.hasAttachment)
            .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
          const items: ListedMessage[] =
            grouped === true &&
            mailboxId !== undefined &&
            !['trash', 'junk', 'drafts'].includes(mailboxId)
              ? grouping(list, mailboxId)
              : list.map((message) => without(message, 'text', 'thread', 'invitation'));
          return { items, next: null as string | null };
        }),
    ),
    getConversation: vi.fn(
      (id: string, { mailboxId, before }: Parameters<ApiClient['getConversation']>[1] = {}) =>
        later((): ConversationPage => {
          const all = exchange(found(id), mailboxId);
          const end = before === undefined ? all.length : all.findIndex((m) => m.id === before);
          const start = Math.max(0, end - 100);
          const page = all.slice(start, end);
          // Le message demandé, toujours.
          if (before === undefined && !page.some((m) => m.id === id)) page.unshift(found(id));
          return {
            items: page.map((m) => ({
              ...without(m, 'text', 'thread', 'invitation'),
              ...{ sent: isSent(m), senderVerified: verified(m) },
            })),
            older: start > 0 ? (all[start]?.id ?? null) : null,
          };
        }),
    ),
    getMessage: vi.fn((id: string) =>
      later((): MailMessage => {
        const message = found(id);
        return {
          ...without(message, 'receivedAt', 'preview', 'hasAttachment', 'thread', 'invitation'),
          ...{
            senderVerified: verified(message),
            cc: [],
            bcc: [],
            date: message.receivedAt,
            attachments:
              message.invitation === undefined
                ? []
                : [
                    {
                      ...{ blobId: 'b1', name: '', type: 'text/calendar', size: 1_200 },
                      ...{ inline: false, url: '', previewUrl: null },
                    },
                  ],
          },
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
    getMailSpace: vi.fn(() =>
      later(() => ({ usedBytes: 1_250_000_000, limitBytes: 25_000_000_000 })),
    ),
    getAbsence: vi.fn(() => later(() => ({ ...absence }))),
    setAbsence: vi.fn((request: AbsenceRequest) =>
      later(() => ({
        ...Object.assign(absence, { state: 'active', ...request }),
      })),
    ),
    stopAbsence: vi.fn(() =>
      later(() => {
        absence.state = 'off';
      }),
    ),
    listImports: vi.fn(() => later(() => structuredClone(imports))),
    startImport: vi.fn(() =>
      later(() => {
        if (imports.some(({ state }) => state === 'running' || state === 'cancelling')) {
          throw new ApiError(409, '/problems/import-open');
        }
        const view: ImportView = {
          ...{ id: `i${String(imports.length + 1)}`, state: 'running' },
          ...{ createdAt: '2026-12-24T09:00:00Z', imported: 0, existing: 0, refused: 0, kept: 0 },
        };
        imports.unshift(view);
        return { ...view };
      }),
    ),
    importMessages: vi.fn(async (importId: string, batch: Blob): Promise<unknown> => {
      const view = importOf(importId);
      const bytes = new Uint8Array(await new Response(batch).arrayBuffer());
      const start = 4 + new DataView(bytes.buffer).getUint32(0);
      const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, start))) as {
        messages: BatchMessage[];
      };
      for (const { mailboxIds } of header.messages) {
        if (!mailboxIds.every((id) => boxes.some((box) => box.id === id))) {
          throw new ApiError(404, '/problems/not-found');
        }
      }
      let at = start;
      for (const message of header.messages) {
        const raw = bytes.slice(at, at + message.size);
        at += message.size;
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
        const print = Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
        if (prints.has(print)) view.existing += 1;
        else {
          prints.add(print);
          view.imported += 1;
          received.push({ ...message, importId, raw: new TextDecoder().decode(raw) });
        }
      }
      return {};
    }),
    knownImportMessages: vi.fn((_importId: string, asked: string[]) =>
      later(() => asked.filter((print) => prints.has(print))),
    ),
    finishImport: vi.fn((id: string) =>
      later(() => {
        const view = importOf(id);
        view.state = 'done';
        return { ...view };
      }),
    ),
    cancelImport: vi.fn((id: string) =>
      later(() => {
        const view = importOf(id);
        view.state = view.state === 'cancelling' ? 'cancelled' : 'cancelling';
        return { ...view };
      }),
    ),
    listMailIdentities: vi.fn(() => later(() => [{ id: 'i1', ...ME }])),
    listSignatures: vi.fn(() =>
      later(() =>
        addresses.items
          .filter(({ state }) => state === 'active')
          .map(({ address }) => ({ email: address, html: signatures.get(address) ?? null })),
      ),
    ),
    saveSignature: vi.fn(({ email, html }: { email: string; html: string }) =>
      later(() => {
        if (html.split('</div>').length > 11) {
          throw new ApiError(422, '/problems/signature-too-long');
        }
        // Comme core : un contenu sans texte retire la signature.
        const empty = html.replace(/<[^>]*>/g, '').trim() === '';
        if (empty) signatures.delete(email);
        else signatures.set(email, html);
        return { email, html: empty ? null : html };
      }),
    ),
    listContacts: vi.fn(({ query = '' }: { query?: string }) =>
      later(() => ({
        items: contacts.filter((c) =>
          JSON.stringify(c).toLowerCase().includes(query.toLowerCase()),
        ),
        next: null,
      })),
    ),
  } satisfies Partial<ApiClient>;
  return {
    api,
    messages,
    boxes,
    calendars,
    contacts,
    addresses,
    absence,
    signatures,
    add,
    imports,
    received,
  };
}
