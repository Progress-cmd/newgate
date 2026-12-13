// Requêtes du drive (TanStack Query) : clés, lectures et invalidation après une modification.
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DriveNode } from '../../lib/api.ts';
import { useServices } from '../../lib/services.ts';

export const driveKeys = {
  all: ['drive'] as const,
  root: ['drive', 'root'] as const,
  node: (id: string) => ['drive', 'node', id] as const,
  children: (id: string) => ['drive', 'children', id] as const,
  picker: (id: string) => ['drive', 'picker', id] as const,
  trash: ['drive', 'trash'] as const,
  usage: ['drive', 'usage'] as const,
  versions: (id: string) => ['drive', 'versions', id] as const,
};

export function useDriveRoot() {
  const { api } = useServices();
  return useQuery({ queryKey: driveKeys.root, queryFn: () => api.getDriveRoot() });
}

export function useDriveNode(id: string) {
  const { api } = useServices();
  return useQuery({ queryKey: driveKeys.node(id), queryFn: () => api.getDriveNode(id) });
}

export function useDriveChildren(id: string) {
  const { api } = useServices();
  return useInfiniteQuery({
    queryKey: driveKeys.children(id),
    queryFn: ({ pageParam }) => api.listDriveChildren(id, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
  });
}

export function useDriveTrash() {
  const { api } = useServices();
  return useInfiniteQuery({
    queryKey: driveKeys.trash,
    queryFn: ({ pageParam }) => api.listDriveTrash(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
  });
}

export function useDriveUsage() {
  const { api } = useServices();
  return useQuery({ queryKey: driveKeys.usage, queryFn: () => api.getDriveUsage() });
}

export function useDriveVersions(id: string) {
  const { api } = useServices();
  return useQuery({ queryKey: driveKeys.versions(id), queryFn: () => api.listDriveVersions(id) });
}

/** Relit tout le drive après une modification (liste, chemin, corbeille, quota). */
export function useRefreshDrive(): () => Promise<void> {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: driveKeys.all });
}

export const flatten = (pages: readonly { items: readonly DriveNode[] }[] | undefined) =>
  pages?.flatMap((p) => p.items) ?? [];
