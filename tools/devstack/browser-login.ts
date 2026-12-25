// Connexion d'un utilisateur de démonstration comme le ferait le navigateur : code d'autorisation et
// PKCE sur le client public newgate-web, formulaire de Keycloak rempli par script. Contrairement au
// password grant (client newgate-devtools), le jeton porte `auth_time`, exigé par les actions qui
// veulent une connexion récente (création d'un mot de passe d'application, D-62). Si le realm exige
// un second facteur, un TOTP est enrôlé à la première connexion.
import { createHash, createHmac, randomBytes } from 'node:crypto';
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

/** Code TOTP (RFC 6238 : HMAC-SHA1, pas de 30 s, 6 chiffres) d'un secret à l'instant `now`. */
export function totp(secret: Buffer, now: number = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = (mac.at(-1) ?? 0) & 0x0f;
  const value = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(value % 1_000_000).padStart(6, '0');
}

/**
 * Codes d'une même connexion. Un code refusé (ses 30 s finissaient pendant la vérification) ne se renvoie pas : le
 * suivant attend la période suivante.
 */
function codes(): (secret: Buffer) => Promise<string> {
  let last: string | undefined;
  return async (secret) => {
    if (totp(secret) === last) {
      await new Promise((resolve) => setTimeout(resolve, 30_000 - (Date.now() % 30_000)));
    }
    last = totp(secret);
    return last;
  };
}

/** Pages et redirections d'une connexion, second facteur et un code refusé compris. */
const MAX_STEPS = 12;

/** Champs d'un formulaire HTML : name → value (entités décodées). */
function formFields(form: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const [input] of form.matchAll(/<input[^>]*>/g)) {
    const name = /\bname="([^"]*)"/.exec(input)?.[1];
    if (name !== undefined)
      fields.set(name, unescapeHtml(/\bvalue="([^"]*)"/.exec(input)?.[1] ?? ''));
  }
  return fields;
}

/** Formulaire d'id donné : adresse d'envoi et contenu, quel que soit l'ordre des attributs. */
export function formNamed(html: string, id: string): { action: string; body: string } | undefined {
  for (const match of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)) {
    const [, attributes = '', body = ''] = match;
    if (!attributes.includes(`id="${id}"`)) continue;
    const action = /\baction="([^"]+)"/.exec(attributes)?.[1];
    return action === undefined ? undefined : { action: unescapeHtml(action), body };
  }
  return undefined;
}

/** Pile de dev par défaut ; la répétition de restauration passe son émetteur et son `fetch`. */
export interface LoginTarget {
  issuer: string;
  redirectUri: string;
  fetch: typeof fetch;
  /** Secret TOTP du compte : rempli à l'enrôlement, relu quand une connexion suivante demande un code. */
  secondFactor?: { secret?: Buffer };
}

const DEV_TARGET: LoginTarget = {
  issuer: REALM_ISSUER,
  redirectUri: REDIRECT_URI,
  fetch: devFetch,
};

export async function browserLogin(
  user: { username: string; password: string },
  target: LoginTarget = DEV_TARGET,
): Promise<string> {
  const { issuer, redirectUri, fetch: send, secondFactor } = target;
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const jar = new Map<string, string>();
  const authorize = new URL(`${issuer}/protocol/openid-connect/auth`);
  for (const [key, value] of Object.entries({
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid',
    state: randomBytes(8).toString('hex'),
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })) {
    authorize.searchParams.set(key, value);
  }

  // Les organisations de Keycloak demandent l'identifiant, puis le mot de passe : un formulaire par
  // page, jusqu'à la redirection vers l'application avec le code. Les redirections internes à
  // Keycloak (actions de connexion) sont suivies.
  let response = await send(authorize, { redirect: 'manual' });
  let code: string | null = null;
  let page = '';
  const nextOtp = codes();
  for (let step = 0; step < MAX_STEPS; step += 1) {
    cookiesOf(response, jar);
    const location = response.headers.get('location');
    if (location !== null) {
      await response.arrayBuffer();
      const next = new URL(location, response.url || issuer);
      if (next.href.startsWith(redirectUri)) {
        code = next.searchParams.get('code');
        page = `retour vers l'appli, erreur ${next.searchParams.get('error') ?? 'aucune'}`;
        break;
      }
      response = await send(next, { redirect: 'manual', headers: { cookie: cookieHeader(jar) } });
      continue;
    }
    const html = await response.text();
    // Second facteur exigé à la première connexion (realm de production, répétition) : enrôlement
    // d'un TOTP avec le secret que la page fournit, comme le ferait une application d'authentification.
    const setup = formNamed(html, 'kc-totp-settings-form');
    if (setup !== undefined) {
      const fields = formFields(setup.body);
      const secret = fields.get('totpSecret');
      if (secret === undefined) throw new Error(`${user.username} : secret TOTP absent de la page`);
      if (secondFactor !== undefined) secondFactor.secret = Buffer.from(secret, 'utf8');
      fields.set('totp', await nextOtp(Buffer.from(secret, 'utf8')));
      fields.set('userLabel', 'connexion scriptée');
      response = await send(setup.action, {
        method: 'POST',
        redirect: 'manual',
        headers: { cookie: cookieHeader(jar) },
        body: new URLSearchParams([...fields]),
      });
      continue;
    }
    const otpForm = formNamed(html, 'kc-otp-login-form');
    if (otpForm !== undefined && secondFactor?.secret !== undefined) {
      response = await send(otpForm.action, {
        method: 'POST',
        redirect: 'manual',
        headers: { cookie: cookieHeader(jar) },
        body: new URLSearchParams({ otp: await nextOtp(secondFactor.secret) }),
      });
      continue;
    }
    const action = formNamed(html, 'kc-form-login')?.action;
    if (action === undefined) {
      // Page inattendue : son titre et ses formulaires suffisent au diagnostic, sans le contenu.
      const title = /<title>([^<]*)<\/title>/.exec(html)?.[1]?.trim() ?? '';
      const forms = [...html.matchAll(/<form[^>]+id="([^"]+)"/g)].map((m) => m[1]).join(',');
      page = `page « ${title} », formulaires [${forms}]`;
      break;
    }
    response = await send(action, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie: cookieHeader(jar) },
      body: new URLSearchParams({ username: user.username, password: user.password }),
    });
  }
  if (code === null) {
    throw new Error(
      `${user.username} : connexion refusée (HTTP ${String(response.status)}, ${page || 'trop de redirections'})`,
    );
  }

  const token = await send(`${issuer}/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
  });
  const body = (await token.json()) as { access_token?: unknown };
  if (typeof body.access_token !== 'string') {
    throw new Error(`${user.username} : échange du code refusé (HTTP ${String(token.status)})`);
  }
  return body.access_token;
}
