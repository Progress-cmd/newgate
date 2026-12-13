// pnpm dev:office : clé de preuve, puis Collabora (profil Compose `office`). Voir office.ts.
import { DEV_OFFICE, ensureProofKey, startOffice } from './office.ts';

const created = ensureProofKey(DEV_OFFICE.proofKeyFile);
console.log(`office: clé de preuve ${created ? 'créée' : 'prête'}`);
startOffice();
console.log('office: éditeur démarré');
