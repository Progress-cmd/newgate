import { useServices } from '../../lib/services.ts';

/** Filtre les adresses de contenu : seules celles de l'origine de contenu (D-77) sont suivies. */
export function useContentUrl(): (url: string | null | undefined) => string | null {
  const { config } = useServices();
  return (url) =>
    url != null && URL.canParse(url) && new URL(url).origin === config.contentOrigin ? url : null;
}
