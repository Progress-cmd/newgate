/** Télécharge par un lien temporaire : l'URL porte un ticket, sans jeton (D-46). */
export function startDownload(url: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
}
