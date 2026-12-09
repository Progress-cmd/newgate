/** Extension (« poste 12 », « ext. 9 », « x9 », « ;ext=3 ») : rien après n'est composé. */
const EXTENSION = /(?:;|\b(?:poste|ext\.?|x)\s*\d).*$/i;

/**
 * Lien `tel:` à partir du numéro saisi : le « (0) » des numéros internationaux et
 * l'extension sont retirés, puis seuls les chiffres et un `+` initial restent.
 * Le texte affiché reste le numéro tel qu'il a été saisi.
 */
export function telHref(value: string): string {
  const number = value.replace(/\(0\)/g, '').replace(EXTENSION, '');
  const digits = number.replace(/\D/g, '');
  return `tel:${number.trim().startsWith('+') ? '+' : ''}${digits}`;
}
