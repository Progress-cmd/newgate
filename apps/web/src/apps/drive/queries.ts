// Requêtes du drive (TanStack Query) : clés, lectures et invalidation après une modification.
import {
  keepPreviousData,
  type InfiniteData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useMemo } from 'react';
import type { ArchiveJob, DriveListOptions, DriveNode, DriveSearchOptions } from '../../lib/api.ts';
import { useServices } from '../../lib/services.ts';

export const driveKeys = {
  all: ['drive'] as const,
  root: ['drive', 'root'] as const,
  node: (id: string) => ['drive', 'node', id] as const,
  children: (id: string, options: DriveListOptions = {}) =>
    ['drive', 'children', id, options] as const,
  search: (q: string, options: DriveSearchOptions) => ['drive', 'search', q, options] as const,
  shared: ['drive', 'shared'] as const,
  shares: (id: string) => ['drive', 'shares', id] as const,
  recent: ['drive', 'recent'] as const,
  favorites: ['drive', 'favorites'] as const,
  picker: (id: string) => ['drive', 'picker', id] as const,
  trash: ['drive', 'trash'] as const,
  usage: ['drive', 'usage'] as const,
  versions: (id: string) => ['drive', 'versions', id] as const,
};

export function useDriveRoot() {
  const { api } = useServices();
  return useQuery({ queryKey: driveKeys.root, queryFn: () => api.getDriveRoot() });
}

/** Un dossier ou un fichier, avec son chemin. Sans identifiant, rien n'est demandé. */
export function useDriveNode(id: string | undefined) {
  const { api } = useServices();
  return useQuery({
    queryKey: driveKeys.node(id ?? ''),
    queryFn: () => api.getDriveNode(id ?? ''),
    enabled: id !== undefined,
  });
}

const pages = {
  initialPageParam: undefined as string | undefined,
  getNextPageParam: (last: { next: string | null }) => last.next ?? undefined,
};

export function useDriveChildren(id: string, options: DriveListOptions) {
  const { api } = useServices();
  return useInfiniteQuery({
    ...pages,
    queryKey: driveKeys.children(id, options),
    queryFn: ({ pageParam }) => api.listDriveChildren(id, pageParam, options),
    // Un autre tri ou filtre : l'ancienne liste reste affichée le temps de recevoir la nouvelle.
    placeholderData: keepPreviousData,
  });
}

/** Résultats d'une recherche, d'un mot ou d'un filtre au moins ; ceux de la précédente restent affichés le temps de recevoir les nouveaux. */
export function useDriveSearch(q: string, options: DriveSearchOptions, enabled: boolean) {
  const { api } = useServices();
  return useInfiniteQuery({
    ...pages,
    queryKey: driveKeys.search(q, options),
    queryFn: ({ pageParam }) =>
      api.searchDrive(q, { ...options, ...(pageParam === undefined ? {} : { cursor: pageParam }) }),
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useDriveRecent() {
  const { api } = useServices();
  return useInfiniteQuery({
    ...pages,
    queryKey: driveKeys.recent,
    queryFn: () => api.listDriveRecent(),
  });
}

export function useDriveFavorites() {
  const { api } = useServices();
  return useInfiniteQuery({
    ...pages,
    queryKey: driveKeys.favorites,
    queryFn: ({ pageParam }) => api.listDriveFavorites(pageParam),
  });
}

/** Ce que d'autres partagent avec la personne. */
export function useDriveShared() {
  const { api } = useServices();
  return useInfiniteQuery({
    ...pages,
    queryKey: driveKeys.shared,
    queryFn: ({ pageParam }) => api.listDriveShared(pageParam),
  });
}

/** Qui a accès à un élément à soi. */
export function useDriveShares(id: string) {
  const { api } = useServices();
  return useQuery({ queryKey: driveKeys.shares(id), queryFn: () => api.listDriveShares(id) });
}

export function useDriveTrash() {
  const { api } = useServices();
  return useInfiniteQuery({
    queryKey: driveKeys.trash,
    ...pages,
    queryFn: ({ pageParam }) => api.listDriveTrash(pageParam),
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

// Hors de `driveKeys.all` : suivi à son rythme, pas relu à chaque modification.
const JOBS = ['drive-archive-jobs'] as const;
/** Entre deux lectures de l'avancement. */
const JOBS_EVERY_MS = 1500;
export const isOpenJob = (job: ArchiveJob) => job.state === 'queued' || job.state === 'running';

/** Compressions et extractions (D-113), suivies tant que l'une d'elles avance. */
export function useArchiveJobs(): readonly ArchiveJob[] | undefined {
  const { api } = useServices();
  return useQuery({
    queryKey: JOBS,
    queryFn: () => api.listDriveArchiveJobs(),
    refetchInterval: ({ state }) => (state.data?.some(isOpenJob) === true ? JOBS_EVERY_MS : false),
  }).data;
}

/** Montre tout de suite un travail lancé, ou retire celui qu'on ferme, sans attendre la prochaine lecture. */
export function useShowArchiveJob() {
  const queryClient = useQueryClient();
  const change = async (next: (jobs: ArchiveJob[]) => ArchiveJob[]) => {
    // Une lecture partie avant ramènerait l'ancienne liste.
    await queryClient.cancelQueries({ queryKey: JOBS });
    queryClient.setQueryData<ArchiveJob[]>(JOBS, (jobs) => next(jobs ?? []));
  };
  return {
    add: (job: ArchiveJob) => change((jobs) => [job, ...jobs.filter((j) => j.jobId !== job.jobId)]),
    update: (job: ArchiveJob) =>
      change((jobs) => jobs.map((j) => (j.jobId === job.jobId ? job : j))),
    remove: (jobId: string) => change((jobs) => jobs.filter((j) => j.jobId !== jobId)),
    reload: () => queryClient.invalidateQueries({ queryKey: JOBS }),
  };
}

/** Relit tout le drive après une modification (liste, chemin, corbeille, quota). */
export function useRefreshDrive(): () => Promise<void> {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: driveKeys.all });
}

type NodePages = InfiniteData<{ items: DriveNode[]; next: string | null }>;

/** Allume ou éteint tout de suite les étoiles des listes affichées, sans attendre le serveur. */
export function useShowFavorites(): (ids: ReadonlySet<string>, favorite: boolean) => void {
  const queryClient = useQueryClient();
  return (ids, favorite) => {
    queryClient.setQueriesData<NodePages>(
      {
        predicate: ({ queryKey: [app, list] }) =>
          app === 'drive' && ['children', 'search', 'recent', 'favorites'].includes(String(list)),
      },
      (data) =>
        data === undefined
          ? data
          : {
              ...data,
              pages: data.pages.map((page) => ({
                ...page,
                items: page.items.map((n) => (ids.has(n.nodeId) ? { ...n, favorite } : n)),
              })),
            },
    );
  };
}

/** Liste paginée, telle que les vues la montrent. */
export interface Listing<N extends DriveNode = DriveNode> {
  nodes: readonly N[];
  isPending: boolean;
  isFetching: boolean;
  error: unknown;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  refetch: () => void;
  loadMore: () => Promise<{ rows: readonly N[]; hasNextPage: boolean; error: unknown }>;
}

interface PagedQuery<N> {
  data: { pages: { items: N[] }[] } | undefined;
  isPending: boolean;
  isFetching: boolean;
  isError: boolean;
  error: unknown;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  refetch: () => Promise<unknown>;
  fetchNextPage: () => Promise<{
    data: { pages: { items: N[] }[] } | undefined;
    hasNextPage: boolean;
    isError: boolean;
    error: unknown;
  }>;
}

export function useListing<N extends DriveNode>(query: PagedQuery<N>): Listing<N> {
  const { data } = query;
  const nodes = useMemo(() => data?.pages.flatMap((page) => page.items) ?? [], [data]);
  return {
    nodes,
    isPending: query.isPending,
    isFetching: query.isFetching,
    error: query.isError ? query.error : null,
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    refetch: () => void query.refetch(),
    loadMore: async () => {
      const next = await query.fetchNextPage();
      return {
        rows: next.data?.pages.flatMap((page) => page.items) ?? [],
        hasNextPage: next.hasNextPage,
        error: next.isError ? next.error : null,
      };
    },
  };
}
