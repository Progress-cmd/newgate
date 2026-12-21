// Spike tâche 2 : écrit EICAR sur le chemin donné. Jamais stocké en clair : assemblé à l'exécution.
import { writeFileSync } from 'node:fs';
const parts = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$', 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE', '!$H+H*'];
writeFileSync(process.argv[2], parts.join(''));
