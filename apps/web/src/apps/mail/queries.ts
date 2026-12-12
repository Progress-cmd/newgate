// Requêtes du mail (TanStack Query) : dossiers, liste par pages, message, adresses d'expédition.
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import type { Mailbox } from '../../lib/api.ts';
import { useServices } from '../../lib/services.ts';

/** Relève du courrier tant que la page est visible. */
const REFRESH_MS = 60_000;

const mailKeys = {
  boxes: ['mail', 'boxes'] as const,
  lists: ['mail', 'list'] as const,
  list: (mailboxId: string) => ['mail', 'list', mailboxId] as const,
  message: (id: string) => ['mail', 'message', id] as const,
  identities: ['mail', 'identities'] as const,
};

export function useMailboxes() {
  const { api } = useServices();
  return useQuery({
    queryKey: mailKeys.boxes,
    queryFn: () => api.listMailboxes(),
    refetchInterval: REFRESH_MS,
  });
}

export function useMessageList(mailboxId: string | undefined) {
  const { api } = useServices();
  return useInfiniteQuery({
    queryKey: mailKeys.list(mailboxId ?? ''),
    queryFn: ({ pageParam }) => api.listMessages(mailboxId ?? '', pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
    enabled: mailboxId !== undefined,
    refetchInterval: REFRESH_MS,
  });
}

/** Message ouvert : lu une fois, jamais gardé, car ses adresses de contenu expirent. */
export function useMessage(id: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: mailKeys.message(id),
    queryFn: () => api.getMessage(id),
    staleTime: Infinity,
    gcTime: 0,
  });
}

export function useIdentities() {
  const { api } = useServices();
  return useQuery({ queryKey: mailKeys.identities, queryFn: () => api.listMailIdentities() });
}

/** Relit les dossiers et les listes après un changement. */
export function useRefreshMail(): () => Promise<void> {
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: mailKeys.boxes }),
      queryClient.invalidateQueries({ queryKey: mailKeys.lists }),
    ]);
  };
}

/** Nom d'un dossier : standard, dans la langue de l'interface ; sinon celui donné par l'utilisateur. */
export const mailboxName = (t: TFunction, box: Mailbox): string =>
  box.role === null ? box.name : t(`mail.roles.${box.role}`);
