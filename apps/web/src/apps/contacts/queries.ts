// Requêtes des contacts (TanStack Query) : pages de 200, recherche, fiche, carnets.
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServices } from '../../lib/services.ts';

/** Contacts par page : 2 000 contacts s'ouvrent vite, la suite à la demande (US-2.1.7). */
export const PAGE_SIZE = 200;

export const contactKeys = {
  all: ['contacts'] as const,
  books: ['contacts', 'books'] as const,
  list: (query: string) => ['contacts', 'list', query] as const,
  contact: (id: string) => ['contacts', 'contact', id] as const,
};

export function useAddressBooks() {
  const { api } = useServices();
  return useQuery({ queryKey: contactKeys.books, queryFn: () => api.listAddressBooks() });
}

export function useContactList(query: string) {
  const { api } = useServices();
  return useInfiniteQuery({
    queryKey: contactKeys.list(query),
    queryFn: ({ pageParam }) =>
      api.listContacts({
        limit: PAGE_SIZE,
        ...(query === '' ? {} : { query }),
        ...(pageParam === undefined ? {} : { cursor: pageParam }),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
    placeholderData: (previous) => previous,
  });
}

export function useContact(id: string) {
  const { api } = useServices();
  return useQuery({ queryKey: contactKeys.contact(id), queryFn: () => api.getContact(id) });
}

export function useRefreshContacts(): () => Promise<void> {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: contactKeys.all });
}
