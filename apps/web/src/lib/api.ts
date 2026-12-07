// Client de l'API core (/api/v1), avec le jeton d'accès courant. Les réponses sont validées par le
// contrat ; les erreurs ne gardent que le statut et le type RFC 9457, jamais le détail brut.
import { z } from 'zod';
import type { Auth } from './auth.ts';

// Pas de compilation par `new Function` : la CSP stricte (sans unsafe-eval) la signalerait.
z.config({ jitless: true });

/** Contrat de GET /api/v1/me (modules/identity/src/http/routes.ts). */
export const meSchema = z.object({
  user: z.object({ id: z.uuid(), email: z.string(), displayName: z.string() }),
  tenant: z.object({ id: z.uuid(), name: z.string(), kind: z.enum(['personal', 'organization']) }),
  entitlements: z.record(z.string(), z.union([z.number(), z.boolean()])),
});
export type Me = z.infer<typeof meSchema>;

const PROBLEM_TYPE = /^\/problems\/[a-z0-9-]{1,64}$/;

export class ApiError extends Error {
  override readonly name = 'ApiError';
  /**
   * @param status statut HTTP (0 : le serveur n'a pas répondu).
   * @param type type RFC 9457 de core (`/problems/<slug>`), ou un type générique de ce client.
   */
  constructor(
    readonly status: number,
    readonly type: string,
  ) {
    super(`API : ${type} (HTTP ${String(status)})`);
  }
}

export interface ApiClient {
  getMe(): Promise<Me>;
}

export interface CreateApiClientOptions {
  auth: Pick<Auth, 'current' | 'renew'>;
  fetch?: typeof globalThis.fetch;
  /**
   * L'API refuse la session : `expired` si le renouvellement a échoué, `rejected` si un jeton
   * renouvelé est encore refusé. L'interface revient à l'accueil.
   */
  onUnauthenticated: (reason: 'expired' | 'rejected') => void;
  baseUrl?: string;
}

async function problemType(response: Response): Promise<string> {
  if (!(response.headers.get('content-type') ?? '').startsWith('application/problem+json')) {
    return '/problems/unknown';
  }
  try {
    const body: unknown = await response.json();
    const type =
      typeof body === 'object' && body !== null ? (body as { type?: unknown }).type : null;
    return typeof type === 'string' && PROBLEM_TYPE.test(type) ? type : '/problems/unknown';
  } catch {
    return '/problems/unknown';
  }
}

export function createApiClient(options: CreateApiClientOptions): ApiClient {
  const fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const baseUrl = options.baseUrl ?? '/api/v1';

  async function send(path: string, token: string | undefined): Promise<Response> {
    const headers = new Headers({ accept: 'application/json' });
    if (token !== undefined) headers.set('authorization', `Bearer ${token}`);
    try {
      return await fetch(`${baseUrl}${path}`, { headers, credentials: 'omit' });
    } catch {
      throw new ApiError(0, '/problems/network');
    }
  }

  function unauthenticated(reason: 'expired' | 'rejected'): never {
    options.onUnauthenticated(reason);
    throw new ApiError(401, '/problems/unauthenticated');
  }

  async function get<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    const sent = options.auth.current()?.accessToken;
    let response = await send(path, sent);
    if (response.status === 401) {
      // Un seul renouvellement, une seule nouvelle tentative : jamais de boucle. Si le jeton a déjà
      // été renouvelé pendant la requête (autre appel, minuteur), il suffit de le réessayer.
      const now = options.auth.current();
      let token: string;
      if (now !== null && now.accessToken !== sent) {
        token = now.accessToken;
      } else {
        const renewed = await options.auth.renew();
        if (renewed === null) unauthenticated('expired');
        token = renewed.accessToken;
      }
      response = await send(path, token);
      if (response.status === 401) unauthenticated('rejected');
    }
    if (!response.ok) throw new ApiError(response.status, await problemType(response));
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new ApiError(response.status, '/problems/invalid-response');
    return parsed.data;
  }

  return {
    getMe: () => get('/me', meSchema),
  };
}
