// pnpm dev:infra (`prepare`, avant docker compose up) et pnpm dev:clamav:signatures (`signatures`). Voir clamav.ts.
import { DEV_CLAMAV, prepareClamavSignatures, updateOfficialSignatures } from './clamav.ts';

const step = process.argv[2];
if (step === 'prepare') {
  prepareClamavSignatures();
  console.log('clamav: signatures de test prêtes');
} else if (step === 'signatures') {
  const code = updateOfficialSignatures();
  if (code === 0) console.log(`clamav: signatures officielles dans ${DEV_CLAMAV.officialDir}`);
  process.exit(code);
} else {
  console.error('usage : tsx tools/devstack/clamav-up.ts prepare|signatures');
  process.exit(2);
}
