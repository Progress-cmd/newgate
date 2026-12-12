// pnpm dev:infra : `prepare` avant docker compose up (fichiers de l'émetteur servis par Caddy),
// `up` après le bootstrap (base stalwart, plan appliqué, Stalwart démarré). Voir stalwart.ts.
import { prepareDevCertificate } from './dev-tls.ts';
import {
  applyPlanAndStart,
  DEV_STALWART,
  ensureStalwartDatabase,
  prepareIssuer,
} from './stalwart.ts';

const step = process.argv[2];
if (step === 'prepare') {
  const { kid, created } = await prepareIssuer();
  console.log(`stalwart: émetteur ${created ? 'créé' : 'prêt'} (kid ${kid})`);
} else if (step === 'up') {
  await ensureStalwartDatabase();
  prepareDevCertificate(DEV_STALWART.technicalDomain);
  await applyPlanAndStart();
  console.log('stalwart: plan appliqué, service démarré');
} else {
  console.error('usage : tsx tools/devstack/stalwart-up.ts prepare|up');
  process.exit(2);
}
