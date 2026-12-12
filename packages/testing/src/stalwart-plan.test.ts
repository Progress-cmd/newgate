import { describe, expect, it } from 'vitest';
import {
  recoveryAdminPassword,
  renderStalwartPlan,
  type StalwartPlanValues,
} from './stalwart-plan.ts';

const values: StalwartPlanValues = {
  issuerUrl: 'http://127.0.0.1:3000/internal/stalwart-oidc',
  technicalDomain: 'dav.newgate.test',
  httpBind: '127.0.0.1:18090',
};

type Operation = { '@type': string; object: string; value: Record<string, unknown> };

const operations = (plan: string): Operation[] =>
  plan
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Operation);

/** Corps des objets d'un type donné, toutes opérations confondues. */
const bodies = (plan: string, object: string): Record<string, unknown>[] =>
  operations(plan)
    .filter((op) => op.object.replace(/^x:/i, '') === object)
    .flatMap((op) =>
      // `update` porte un correctif ; `upsert` et `reconcile`, une table identifiant → corps.
      op['@type'] === 'update'
        ? [op.value]
        : (Object.values(op.value) as Record<string, unknown>[]),
    );

describe('renderStalwartPlan with an explicit template', () => {
  it('replaces each quoted placeholder by the JSON encoding of its value', () => {
    const plan = renderStalwartPlan(
      { ...values, technicalDomain: 'a"b' },
      '{"@type":"update","object":"X","value":{"d":"{{technicalDomain}}"}}\n',
    );
    expect(JSON.parse(plan.trim())).toEqual({
      '@type': 'update',
      object: 'X',
      value: { d: 'a"b' },
    });
  });

  it('refuses a placeholder it has no value for', () => {
    expect(() => renderStalwartPlan(values, '{"a":"{{nope}}"}')).toThrow(/nope/);
  });

  it('refuses a placeholder that is not a whole JSON string', () => {
    expect(() => renderStalwartPlan(values, '{"a":"x{{technicalDomain}}"}')).toThrow(/placeholder/);
  });

  it('refuses a line that is not JSON', () => {
    expect(() => renderStalwartPlan(values, '# comment\n')).toThrow(/line 1/);
  });
});

describe('renderStalwartPlan with the versioned template (D-59, D-66)', () => {
  const plan = renderStalwartPlan(values);

  it('produces one JSON operation per line', () => {
    expect(operations(plan).length).toBeGreaterThan(0);
  });

  it('declares the issuer as the only directory, with a strict audience', () => {
    const [directory, ...others] = bodies(plan, 'Directory');
    expect(others).toEqual([]);
    expect(directory).toMatchObject({
      '@type': 'Oidc',
      issuerUrl: values.issuerUrl,
      usernameDomain: values.technicalDomain,
      acceptedAudiences: { 'newgate-stalwart': true },
      unscopedTokens: 'reject',
      skipAudienceValidation: false,
      allowIdTokenClaims: false,
    });
  });

  it('turns off directory queries, free/busy sharing and scheduling', () => {
    expect(bodies(plan, 'Sharing')).toContainEqual(
      expect.objectContaining({ allowDirectoryQueries: false }),
    );
    expect(bodies(plan, 'Calendar')).toContainEqual(
      expect.objectContaining({ shareFreeBusy: false }),
    );
    expect(bodies(plan, 'CalendarScheduling')).toContainEqual(
      expect.objectContaining({ enable: false, httpRsvpEnable: false }),
    );
  });

  it('listens on HTTP only, on the given address', () => {
    const listeners = bodies(plan, 'NetworkListener');
    expect(listeners).toEqual([
      expect.objectContaining({ protocol: 'http', bind: { [values.httpBind]: true } }),
    ]);
  });

  it('disables the bundled web interface, which Stalwart would fetch from GitHub', () => {
    const applications = bodies(plan, 'Application');
    expect(applications.length).toBeGreaterThan(0);
    for (const application of applications) expect(application).toMatchObject({ enable: false });
  });

  it('logs to the console only, unbuffered', () => {
    expect(bodies(plan, 'Tracer')).toEqual([
      expect.objectContaining({ '@type': 'Stdout', buffered: false, enable: true }),
    ]);
  });

  it('never grants the full scope, a tenant or a licence', () => {
    expect(plan).not.toMatch(/scope:full|Tenant|Enterprise|licen[cs]e/i);
  });
});

describe('recoveryAdminPassword', () => {
  it('never starts with a dash (read as an option) nor an underscore (read as a hash)', () => {
    const passwords = Array.from({ length: 500 }, () => recoveryAdminPassword());
    for (const password of passwords) expect(password).toMatch(/^[0-9a-f]{48}$/);
    expect(new Set(passwords).size).toBe(passwords.length);
  });
});
