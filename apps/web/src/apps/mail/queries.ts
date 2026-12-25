// Requêtes du mail (TanStack Query) : dossiers, liste par pages, message, adresses d'expédition.
import {
  type InfiniteData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useMemo } from 'react';
import type {
  ConversationMessage,
  ConversationPage,
  ListedMessage,
  Mailbox,
  MailMessage,
  MailSpace,
  MailAbsence,
  MailSignature,
  MessageFilter,
  MessagePage,
  MessageSummary,
} from '../../lib/api.ts';
import { ApiError } from '../../lib/api.ts';
import { useServices } from '../../lib/services.ts';
import { searchable } from './filing.ts';
import { lineId } from './groups.ts';
import { useStable } from '../../lib/use-stable.ts';

/** Relève du courrier tant que la page est visible. */
const REFRESH_MS = 60_000;

/** Ce que la liste montre. */
export interface Listing {
  mailboxId?: string;
  q?: string;
  filter?: MessageFilter;
  /** Une ligne par échange. */
  grouped?: true;
}

const mailKeys = {
  boxes: ['mail', 'boxes'] as const,
  lists: ['mail', 'list'] as const,
  list: (wanted: Listing) => ['mail', 'list', wanted] as const,
  message: (id: string) => ['mail', 'message', id] as const,
  invitations: ['mail', 'invitation'] as const,
  invitation: (id: string) => ['mail', 'invitation', id] as const,
  conversations: ['mail', 'conversation'] as const,
  conversation: (id: string, folder: string) => ['mail', 'conversation', id, folder] as const,
  identities: ['mail', 'identities'] as const,
  signatures: ['mail', 'signatures'] as const,
  addresses: ['mail', 'addresses'] as const,
  space: ['mail', 'space'] as const,
  absence: ['mail', 'absence'] as const,
  imports: ['mail', 'imports'] as const,
};

export function useMailboxes() {
  const { api } = useServices();
  return useQuery({
    queryKey: mailKeys.boxes,
    queryFn: () => api.listMailboxes(),
    refetchInterval: REFRESH_MS,
  });
}

/** Lignes d'un dossier ou d'une recherche ; `items` les réunit, chacune une fois. */
export function useMessageList(wanted: Listing, enabled: boolean) {
  const { api } = useServices();
  const list = useInfiniteQuery({
    queryKey: mailKeys.list(wanted),
    queryFn: ({ pageParam }) =>
      api.listMessages({ ...wanted, ...(pageParam === undefined ? {} : { cursor: pageParam }) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
    enabled,
    refetchInterval: REFRESH_MS,
  });
  const { data } = list;
  const items = useMemo(() => {
    // Une page peut rendre un message déjà vu, quand la liste a bougé entre-temps.
    const all = new Map<string, ListedMessage>();
    for (const item of data?.pages.flatMap((page) => page.items) ?? []) {
      if (!all.has(lineId(item))) all.set(lineId(item), item);
    }
    return [...all.values()];
  }, [data]);
  return { list, items };
}

export type MessageMarks = Partial<Pick<MessageSummary, 'seen' | 'flagged'>>;

/** Montre tout de suite un état lu ou suivi, dans les listes et le message ouvert, sans rien relire. */
export function useMarkShown(): (ids: readonly string[], marks: MessageMarks) => void {
  const client = useQueryClient();
  return useStable((ids: readonly string[], marks: MessageMarks) => {
    const wanted = new Set(ids);
    client.setQueriesData<InfiniteData<MessagePage>>({ queryKey: mailKeys.lists }, (data) =>
      data === undefined
        ? undefined
        : {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              items: page.items.map((item) => {
                const own = wanted.has(item.id) ? { ...item, ...marks } : item;
                const { conversation } = item;
                if (conversation?.members.some((m) => wanted.has(m.id)) !== true) return own;
                const members = conversation.members.map((m) =>
                  wanted.has(m.id) ? { ...m, ...marks } : m,
                );
                return { ...own, conversation: { ...conversation, members } };
              }),
            })),
          },
    );
    client.setQueriesData<InfiniteData<ConversationPage>>(
      { queryKey: mailKeys.conversations },
      (data) =>
        data === undefined
          ? undefined
          : {
              ...data,
              pages: data.pages.map((page) => ({
                ...page,
                items: page.items.map((m) => (wanted.has(m.id) ? { ...m, ...marks } : m)),
              })),
            },
    );
    for (const id of ids) {
      client.setQueryData<MailMessage>(mailKeys.message(id), (message) =>
        message === undefined ? undefined : { ...message, ...marks },
      );
    }
  });
}

/**
 * Montre tout de suite des messages dans leurs nouveaux dossiers : ils quittent la liste de l'ancien, et les
 * résultats d'une recherche quand elle n'y cherche pas. La relecture qui suit fait foi.
 */
export function useMovedShown(): (
  moved: ReadonlyMap<string, string[]>,
  boxes: readonly Mailbox[],
) => void {
  const client = useQueryClient();
  return useStable((moved: ReadonlyMap<string, string[]>, boxes: readonly Mailbox[]) => {
    // Une relecture partie avant le déplacement les ferait revenir.
    void client.cancelQueries({ queryKey: mailKeys.lists });
    for (const [key, data] of client.getQueriesData<InfiniteData<MessagePage>>({
      queryKey: mailKeys.lists,
    })) {
      if (data === undefined) continue;
      const { mailboxId } = key[2] as Listing;
      const stays = (mailboxIds: readonly string[]) =>
        mailboxId === undefined
          ? searchable({ mailboxIds }, boxes)
          : mailboxIds.includes(mailboxId);
      client.setQueryData<InfiniteData<MessagePage>>(key, {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          items: page.items.flatMap((m) => {
            const { conversation } = m;
            if (conversation !== undefined) {
              // La ligne reste tant qu'un message de l'échange est encore dans le dossier.
              const members = conversation.members.flatMap((one) => {
                const to = moved.get(one.id);
                if (to === undefined) return [one];
                return stays(to) ? [{ ...one, mailboxIds: to }] : [];
              });
              return members.length === 0
                ? []
                : [{ ...m, conversation: { ...conversation, members } }];
            }
            const mailboxIds = moved.get(m.id);
            if (mailboxIds === undefined) return [m];
            return stays(mailboxIds) ? [{ ...m, mailboxIds }] : [];
          }),
        })),
      });
    }
    for (const [id, mailboxIds] of moved) {
      client.setQueryData<MailMessage>(mailKeys.message(id), (message) =>
        message === undefined ? undefined : { ...message, mailboxIds },
      );
    }
  });
}

/** Relit le nombre de messages non lus, sans toucher aux listes. */
export function useRefreshCounts(): () => Promise<void> {
  const client = useQueryClient();
  return useStable(() => client.invalidateQueries({ queryKey: mailKeys.boxes }));
}

/** Message ouvert : lu une fois, jamais gardé, car ses adresses de contenu expirent. */
export function useMessage(id: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: mailKeys.message(id),
    queryFn: () => api.getMessage(id),
    staleTime: Infinity,
    gcTime: 0,
    // Un échange en déplie plusieurs à la fois : `core` peut demander d'attendre son tour.
    retry: (count, error) => count < 3 && error instanceof ApiError && error.status === 429,
    retryDelay: (_, error) => (error instanceof ApiError ? (error.retryAfter ?? 1) : 1) * 1000,
  });
}

/** Échange ouvert, du plus ancien au plus récent ; `fetchNextPage` rend les messages d'avant. */
export function useConversation(id: string, folder: string) {
  const { api } = useServices();
  const conversation = useInfiniteQuery({
    queryKey: mailKeys.conversation(id, folder),
    queryFn: ({ pageParam }) =>
      api.getConversation(id, {
        mailboxId: folder,
        ...(pageParam === undefined ? {} : { before: pageParam }),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.older ?? undefined,
    refetchInterval: REFRESH_MS,
    // Relu à chaque ouverture : ce qui s'y déplie d'office dépend de ce qui n'est pas lu.
    gcTime: 0,
  });
  const { data } = conversation;
  const items = useMemo(() => {
    const all = new Map<string, ConversationMessage>();
    for (const page of data?.pages.toReversed() ?? []) {
      for (const item of page.items) all.set(item.id, item);
    }
    return [...all.values()];
  }, [data]);
  return { conversation, items };
}

export function useIdentities() {
  const { api } = useServices();
  return useQuery({ queryKey: mailKeys.identities, queryFn: () => api.listMailIdentities() });
}

/** Signature de chaque adresse d'où l'on écrit. */
export function useSignatures() {
  const { api } = useServices();
  return useQuery({ queryKey: mailKeys.signatures, queryFn: () => api.listSignatures() });
}

/** Montre une signature enregistrée sans tout relire. */
export function useSignatureShown(): (saved: MailSignature) => void {
  const client = useQueryClient();
  return useStable((saved: MailSignature) => {
    client.setQueryData<MailSignature[]>(mailKeys.signatures, (all) =>
      all?.map((item) => (item.email === saved.email ? saved : item)),
    );
  });
}

/** Adresses de l'utilisateur et leurs redirections. */
export function useOwnAddresses() {
  const { api } = useServices();
  return useQuery({
    queryKey: mailKeys.addresses,
    queryFn: () => api.listOwnAddresses(),
    staleTime: 5 * 60_000,
  });
}

/** Invitation d'un message : ce que le mail en dit, puis ce que l'agenda y lit ; null s'il n'y en a pas. */
export function useInvitation(messageId: string, timeZone: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: mailKeys.invitation(messageId),
    queryFn: async () => {
      const received = await api.getInvitation(messageId);
      if (received === null) return null;
      const file = new Blob([received.ics]);
      const view = await api.readInvitation(file, timeZone);
      return view === null ? null : { ...received, file, view };
    },
    staleTime: Infinity,
    // L'agenda change ailleurs : relue à chaque ouverture.
    gcTime: 0,
    retry: false,
  });
}

/** Relit toutes les invitations affichées. */
export function useRefreshInvitations(): () => Promise<void> {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: mailKeys.invitations });
}

/** À partir d'ici, Mail prévient (D-120). */
export const isNearlyFull = ({ usedBytes, limitBytes }: MailSpace): boolean =>
  usedBytes >= 0.9 * limitBytes;

/** Avant le dernier octet : un message ordinaire peut déjà ne plus entrer. */
export const isFull = ({ usedBytes, limitBytes }: MailSpace): boolean =>
  usedBytes >= 0.99 * limitBytes;

/** Place prise par les messages, agendas et contacts, et sa limite. */
export function useMailSpace() {
  const { api } = useServices();
  return useQuery({
    queryKey: mailKeys.space,
    queryFn: () => api.getMailSpace(),
    // Un ordre de grandeur : inutile de la relire à chaque dossier ouvert.
    staleTime: 5 * 60_000,
    // Presque pleine, on y fait de la place : l'avertissement doit s'en aller de lui-même.
    refetchInterval: ({ state }) =>
      state.data !== undefined && isNearlyFull(state.data) ? 20_000 : false,
  });
}

/** Réponse d'absence, en jours du fuseau où ils ont été choisis. */
export function useAbsence() {
  const { api } = useServices();
  return useQuery({
    queryKey: mailKeys.absence,
    queryFn: () => api.getAbsence(),
    // Elle commence et finit toute seule, à minuit.
    refetchInterval: 5 * 60_000,
  });
}

/** Montre la réponse telle qu'elle vient d'être écrite. */
export function useAbsenceShown(): (absence: MailAbsence) => void {
  const client = useQueryClient();
  return useStable((absence: MailAbsence) => {
    // Une lecture partie avant l'écriture ne doit pas la recouvrir.
    void client.cancelQueries({ queryKey: mailKeys.absence });
    client.setQueryData<MailAbsence>(mailKeys.absence, absence);
  });
}

/** Imports de messages, le plus récent d'abord. */
export function useImports() {
  const { api } = useServices();
  return useQuery({ queryKey: mailKeys.imports, queryFn: () => api.listImports() });
}

/** Relit les adresses, et celles d'où l'on écrit. */
export function useRefreshAddresses(): () => Promise<void> {
  const client = useQueryClient();
  return useStable(async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: mailKeys.addresses }),
      client.invalidateQueries({ queryKey: mailKeys.identities }),
      client.invalidateQueries({ queryKey: mailKeys.signatures }),
    ]);
  });
}

/** Relit les dossiers et les listes après un changement ; rend faux si ce qu'on voit n'est pas à jour. */
export function useRefreshMail(): () => Promise<boolean> {
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: mailKeys.boxes }),
      queryClient.invalidateQueries({ queryKey: mailKeys.lists }),
      queryClient.invalidateQueries({ queryKey: mailKeys.conversations }),
    ]);
    return queryClient
      .getQueryCache()
      .findAll({ queryKey: mailKeys.lists, type: 'active' })
      .every(({ state }) => state.status === 'success' && !state.isInvalidated);
  };
}

/** Nom d'un dossier : standard, dans la langue de l'interface ; sinon celui donné par l'utilisateur. */
export const mailboxName = (t: TFunction, box: Mailbox): string =>
  box.role === null ? box.name : t(`mail.roles.${box.role}`);
