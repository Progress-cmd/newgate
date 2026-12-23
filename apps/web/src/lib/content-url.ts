/** L'adresse si elle est sur l'origine de contenu (D-77, D-94), sinon rien : aucune autre n'est suivie. */
export function contentUrlOn(origin: string | null, url: string | null | undefined): string | null {
  return url != null && URL.canParse(url) && new URL(url).origin === origin ? url : null;
}
