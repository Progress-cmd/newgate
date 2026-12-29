// Requêtes des contacts (TanStack Query) : pages de 200, recherche, fiche, carnets.
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Contact } from '../../lib/api.ts';
import { useServices } from '../../lib/services.ts';

/** Contacts par page : 2 000 contacts s'ouvrent vite, la suite à la demande (US-2.1.7). */
export const PAGE_SIZE = 200;

export const contactKeys = {
  all: ['contacts'] as const,
  books: ['contacts', 'books'] as const,
  groups: ['contacts', 'groups'] as const,
  list: (query: string, book: string | null, group: string | null) =>
    ['contacts', 'list', query, book, group] as const,
  contact: (id: string) => ['contacts', 'contact', id] as const,
};

export function useAddressBooks() {
  const { api } = useServices();
  return useQuery({ queryKey: contactKeys.books, queryFn: () => api.listAddressBooks() });
}

/** Groupes que portent les fiches, avec leur nombre. */
export function useContactGroups() {
  const { api } = useServices();
  return useQuery({ queryKey: contactKeys.groups, queryFn: () => api.listContactGroups() });
}

/** Lus à chaque ouverture : le carnet a pu changer sur un autre appareil. */
export function useContactDuplicates() {
  const { api } = useServices();
  return useQuery({
    queryKey: ['contacts', 'duplicates'],
    queryFn: () => api.listContactDuplicates(),
    staleTime: 0,
  });
}

export function useContactList(query: string, book: string | null, group: string | null) {
  const { api } = useServices();
  return useInfiniteQuery({
    queryKey: contactKeys.list(query, book, group),
    queryFn: ({ pageParam }) =>
      api.listContacts({
        limit: PAGE_SIZE,
        ...(query === '' ? {} : { query }),
        ...(book === null ? {} : { addressBookId: book }),
        ...(group === null ? {} : { group }),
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

/** Photo d'une fiche ; sa clé porte la version : une photo changée ailleurs est relue. */
export function useContactPhoto(contact: Contact | null | undefined): {
  url: string | undefined;
  failed: boolean;
} {
  const { api } = useServices();
  const version = contact?.photo;
  const id = contact?.id ?? '';
  const photo = useQuery({
    queryKey: ['contact-photo', id, version],
    queryFn: () => api.readContactPhoto(id),
    enabled: version !== undefined,
    staleTime: Infinity,
  });
  return { url: photo.data, failed: photo.isError };
}

export function useRefreshContacts(): () => Promise<void> {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: contactKeys.all });
}
