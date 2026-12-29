// Requêtes de l'agenda (TanStack Query) et rafraîchissement au retour sur l'onglet.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useServices } from '../../lib/services.ts';

export const calendarKeys = {
  all: ['calendar'] as const,
  calendars: ['calendar', 'calendars'] as const,
  occurrences: (from: string, to: string, timeZone: string) =>
    ['calendar', 'occurrences', from, to, timeZone] as const,
  search: (query: string, timeZone: string) => ['calendar', 'search', query, timeZone] as const,
  /** Dans la famille des contacts : une fiche changée les relit, un événement déplacé non. */
  birthdays: ['contacts', 'birthdays'] as const,
  event: (id: string) => ['calendar', 'event', id] as const,
};

export function useCalendars() {
  const { api } = useServices();
  return useQuery({ queryKey: calendarKeys.calendars, queryFn: () => api.listCalendars() });
}

export function useOccurrences(window: { from: string; to: string; timeZone: string }) {
  const { api } = useServices();
  return useQuery({
    queryKey: calendarKeys.occurrences(window.from, window.to, window.timeZone),
    queryFn: () => api.listOccurrences(window),
    placeholderData: (previous) => previous,
  });
}

/** Masqués, ils ne sont pas demandés. */
export function useBirthdays(shown: boolean) {
  const { api } = useServices();
  return useQuery({
    queryKey: calendarKeys.birthdays,
    queryFn: () => api.listContactBirthdays(),
    enabled: shown,
  });
}

/** Recherche ; vide, elle ne demande rien. */
export function useEventSearch(query: string, timeZone: string) {
  const { api } = useServices();
  return useQuery({
    queryKey: calendarKeys.search(query, timeZone),
    queryFn: () => api.searchEvents({ query, timeZone }),
    enabled: query !== '',
    placeholderData: (previous) => previous,
  });
}

export function useEvent(id: string) {
  const { api } = useServices();
  return useQuery({ queryKey: calendarKeys.event(id), queryFn: () => api.getEvent(id) });
}

/** Relit l'agenda après une modification. */
export function useRefreshCalendar(): () => Promise<void> {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: calendarKeys.all });
}

/** Le téléphone a pu changer l'agenda pendant l'absence : relecture au retour sur l'onglet. */
export function useRefreshOnVisible(): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    const onChange = () => {
      if (document.visibilityState === 'visible') {
        void queryClient.invalidateQueries({ queryKey: calendarKeys.all });
        void queryClient.invalidateQueries({ queryKey: calendarKeys.birthdays });
      }
    };
    document.addEventListener('visibilitychange', onChange);
    return () => {
      document.removeEventListener('visibilitychange', onChange);
    };
  }, [queryClient]);
}
