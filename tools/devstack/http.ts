// Accès HTTPS à la pile de dev depuis l'hôte : CA interne de Caddy et résolution de *.localhost.
import { Agent, fetch as undiciFetch } from 'undici';
import { caddyRootCa, localhostLookup } from './dev-env.ts';

let agent: Agent | undefined;

export function devAgent(): Agent {
  agent ??= new Agent({ connect: { ca: caddyRootCa(), lookup: localhostLookup } });
  return agent;
}

/** `fetch` compatible avec l'API standard, passant par l'agent de la pile (pour jose, startCore…). */
export const devFetch = ((input: string | URL, init?: RequestInit) =>
  undiciFetch(input, {
    ...(init as Parameters<typeof undiciFetch>[1]),
    dispatcher: devAgent(),
  })) as unknown as typeof fetch;

export async function closeDevAgent(): Promise<void> {
  await agent?.close();
  agent = undefined;
}
