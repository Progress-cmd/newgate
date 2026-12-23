// Morceaux de la répétition : en CI, chacun a sa machine, et ils tournent en même temps. Sans morceau demandé, sur un
// poste, tout s'enchaîne sur la même instance.
//   backup    sauvegarde, machine vierge, restauration, puis tous les contrôles de l'instance restaurée (isolements,
//             pare-feu, visionneuse)
//   failures  pannes de l'antivirus, perte du disque entre deux sauvegardes (journaux), incident sur l'éditeur
export const REHEARSAL_PARTS = ['backup', 'failures'] as const;
type Part = (typeof REHEARSAL_PARTS)[number];

export function rehearsalPlan(asked: string | undefined): Record<Part, boolean> {
  const all = asked === undefined || asked === '';
  if (!all && !REHEARSAL_PARTS.some((part) => part === asked))
    throw new Error(`NEWGATE_REHEARSAL_PART : morceau « ${asked} » inconnu`);
  return { backup: all || asked === 'backup', failures: all || asked === 'failures' };
}
