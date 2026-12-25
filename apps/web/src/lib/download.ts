/** Enregistre un contenu sur l'appareil, sous un nom que tous les systèmes acceptent. */
export function downloadText(name: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name.replace(/[\\/:*?"<>|\p{Cc}]/gu, '-');
  link.click();
  // Certains navigateurs lisent l'adresse après le clic.
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 10_000);
}
