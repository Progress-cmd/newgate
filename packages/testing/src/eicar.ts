// Fichier de test EICAR, assemblé à l'exécution : écrit en clair dans le dépôt, il ferait réagir les
// antivirus du poste et de GitHub. Il n'est jamais écrit sur disque par ce module.
const PIECES = [
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$',
  'RACIE'.split('').reverse().join('') + '-STANDARD-ANTI',
  'VIRUS-TEST-FILE',
  '!$H+H*',
] as const;

/** Les 68 octets du fichier de test EICAR. */
export function eicar(): Buffer {
  return Buffer.from(PIECES.join(''), 'latin1');
}
