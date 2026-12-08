// Page /silent-renew.html, chargée dans l'iframe cachée de la restauration silencieuse (D-38) :
// transmet la réponse de Keycloak à la fenêtre parente (même origine), puis s'arrête.
import { UserManager } from 'oidc-client-ts';
import { oidcSettings } from './lib/auth.ts';
import { fetchWebConfig } from './lib/config.ts';

void fetchWebConfig()
  .then((config) =>
    new UserManager(oidcSettings(config, globalThis.location.origin)).signinSilentCallback(),
  )
  .catch(() => undefined);
