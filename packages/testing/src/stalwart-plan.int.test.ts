import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MAIL_TEST_ISSUER_URL,
  type RecoveryAdmin,
  startStalwartTestServer,
  type StalwartMailPorts,
  type StalwartTestServer,
} from './stalwart.ts';
import { createTestIssuer, type TestIssuer } from './stalwart-issuer.ts';
import { DKIM_ROTATE_AFTER_MS, renderStalwartPlan } from './stalwart-plan.ts';

/*
 * Contrat du plan mail (tâche 5 du plan 2.2) contre la version épinglée : le plan rendu avec le
 * mail s'applique en mode récupération, puis le serveur démarré garde exactement ce que le plan
 * demande (rôle, listes HTTP de l'antispam coupées, règles de l'image chargées).
 */

const CORE = 'urn:ietf:params:jmap:core';
const STALWART = 'urn:stalwart:jmap';

let issuer: TestIssuer;
let server: StalwartTestServer & StalwartMailPorts;

beforeAll(async () => {
  issuer = await createTestIssuer({ publicUrl: MAIL_TEST_ISSUER_URL });
  server = await startStalwartTestServer({ issuer, mail: true, mailDomains: ['courrier.test'] });
  // Les règles de l'image se chargent par une tâche après le démarrage : l'attendre avant tout
  // passage en mode récupération, qui l'interromprait.
  const deadline = Date.now() + 120_000;
  while (!/spam\.rules-updated/.test(server.logs())) {
    if (Date.now() > deadline) throw new Error(`spam rules not loaded:\n${server.logs()}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}, 300_000);

afterAll(async () => {
  await server.stop();
  await issuer.stop();
});

async function list(admin: RecoveryAdmin, object: string, properties?: string[]) {
  const [response] = await admin.jmap(
    [CORE, STALWART],
    [[`x:${object}/get`, { accountId: admin.accountId, ids: null, properties }, 'g']],
  );
  const result = response?.[1].list as Record<string, unknown>[] | undefined;
  if (!result) throw new Error(`x:${object}/get failed: ${JSON.stringify(response)}`);
  return result;
}

/** Permissions du rôle `user` demandées par le plan rendu. */
function plannedUserPermissions(): string[] {
  const plan = renderStalwartPlan({
    issuerUrl: MAIL_TEST_ISSUER_URL,
    technicalDomain: server.technicalDomain,
    httpBind: '0.0.0.0:8080',
  });
  const line = plan.split('\n').find((l) => l.includes('"object":"Role"'));
  const role = JSON.parse(line ?? '{}') as {
    value: { 'role-user': { enabledPermissions: Record<string, boolean> } };
  };
  return Object.keys(role.value['role-user'].enabledPermissions).sort();
}

describe('plan mail appliqué à la version épinglée', () => {
  it('keeps exactly the planned permissions in the user role after start', async () => {
    const roles = await server.withRecovery((admin) =>
      list(admin, 'Role', ['description', 'enabledPermissions', 'disabledPermissions']),
    );
    const user = roles.find((r) => String(r.description).startsWith('NewGate user'));
    expect(user).toBeDefined();
    const enabled = Object.keys(user?.enabledPermissions ?? {}).sort();
    expect(enabled).toEqual(plannedUserPermissions());
  });

  it('loads the spam rules of the image and keeps every HTTP list off', async () => {
    const [rules, lookups] = await server.withRecovery(async (admin) => [
      await list(admin, 'SpamRule', ['name']),
      await list(admin, 'HttpLookup', ['namespace', 'enable']),
    ]);
    expect(rules.length).toBeGreaterThan(50);
    expect(lookups.map((l) => l.namespace).sort()).toEqual([
      'stwt_disposable_domains',
      'stwt_free_domains',
      'stwt_openphish',
      'stwt_phishtank',
    ]);
    for (const lookup of lookups) expect(lookup.enable).toBe(false);
    expect(server.logs()).not.toMatch(
      /openphish\.com|phishtank\.com|disposable\.github|gist\.githubusercontent/,
    );
  });

  it('creates the mail domain with an automatic DKIM key, never rotated on its own', async () => {
    const domains = await server.withRecovery((admin) =>
      list(admin, 'Domain', ['name', 'dkimManagement']),
    );
    expect(domains).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'courrier.test',
          // DNS tenu à la main : une clé tournée d'office (90 jours par défaut) ne serait pas publiée.
          dkimManagement: expect.objectContaining({
            '@type': 'Automatic',
            rotateAfter: DKIM_ROTATE_AFTER_MS,
          }) as unknown,
        }),
      ]),
    );
  });
});
