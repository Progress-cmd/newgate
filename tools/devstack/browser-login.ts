// Connexion d'un utilisateur de démonstration comme le ferait le navigateur : code d'autorisation et
// PKCE sur le client public newgate-web, formulaire de Keycloak rempli par script. Contrairement au
// password grant (client newgate-devtools), le jeton porte `auth_time`, exigé par les actions qui
// veulent une connexion récente (création d'un mot de passe d'application, D-62).
import { createHash, randomBytes } from 'node:crypto';
import { publicUrl, REALM_ISSUER } from './dev-env.ts';
import { devFetch } from './http.ts';

const CLIENT_ID = 'newgate-web';
const REDIRECT_URI = publicUrl('', '/auth/callback');

/** Cookies de session de Keycloak, gardés entre la page de connexion et l'envoi du formulaire. */
function cookiesOf(response: Response, jar: Map<string, string>): void {
  for (const line of response.headers.getSetCookie()) {
    const [pair = ''] = line.split(';');
    const index = pair.indexOf('=');
    if (index > 0) jar.set(pair.slice(0, index), pair.slice(index + 1));
  }
}
const cookieHeader = (jar: Map<string, string>) =>
  [...jar].map(([name, value]) => `${name}=${value}`).join('; ');

/** Décode les entités HTML de l'attribut `action` du formulaire (`&amp;`). */
const unescapeHtml = (value: string) =>
  value
    .replace(/&amp;/g, '&')
    .replace(/&#x3d;|&#61;/gi, '=')
    .replace(/&quot;/g, '"');

export async function browserLogin(user: { username: string; password: string }): Promise<string> {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const jar = new Map<string, string>();
  const authorize = new URL(`${REALM_ISSUER}/protocol/openid-connect/auth`);
  for (const [key, value] of Object.entries({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: 'openid',
    state: randomBytes(8).toString('hex'),
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })) {
    authorize.searchParams.set(key, value);
  }

  // Les organisations de Keycloak demandent l'identifiant, puis le mot de passe : un formulaire par
  // page, jusqu'à la redirection vers l'application avec le code.
  let response = await devFetch(authorize, { redirect: 'manual' });
  let code: string | null = null;
  for (let step = 0; step < 4; step += 1) {
    cookiesOf(response, jar);
    const location = response.headers.get('location');
    if (location !== null) {
      await response.arrayBuffer();
      code = new URL(location).searchParams.get('code');
      break;
    }
    const html = await response.text();
    const action = /<form[^>]+id="kc-form-login"[^>]+action="([^"]+)"/.exec(html)?.[1];
    if (action === undefined) break;
    response = await devFetch(unescapeHtml(action), {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie: cookieHeader(jar) },
      body: new URLSearchParams({ username: user.username, password: user.password }),
    });
  }
  if (code === null) {
    throw new Error(`${user.username} : connexion refusée (HTTP ${String(response.status)})`);
  }

  const token = await devFetch(`${REALM_ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    }),
  });
  const body = (await token.json()) as { access_token?: unknown };
  if (typeof body.access_token !== 'string') {
    throw new Error(`${user.username} : échange du code refusé (HTTP ${String(token.status)})`);
  }
  return body.access_token;
}
