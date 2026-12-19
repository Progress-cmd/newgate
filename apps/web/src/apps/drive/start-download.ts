/** Télécharge par un lien temporaire : l'URL porte un ticket, sans jeton (D-46). */
export function startDownload(url: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  // Sans cet attribut, le clic est une navigation : elle ferait demander s'il faut quitter un document
  // non enregistré, et un lien refusé remplacerait l'appli. Le nom reste celui donné par le serveur.
  link.download = '';
  document.body.append(link);
  link.click();
  link.remove();
}
