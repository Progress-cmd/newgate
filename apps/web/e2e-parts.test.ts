import { afterEach, describe, expect, it, vi } from 'vitest';
import { E2E_PARTS, OFFICE_PARTS, projectsOf } from './e2e/parts.ts';

const named = (...names: string[]) => names.map((name) => ({ name }));
const parts = { un: ['a', 'b'], deux: ['c'] };

describe('projectsOf', () => {
  it('keeps every project without a part, as on a developer machine', () => {
    expect(projectsOf(named('a', 'b', 'c'), parts, undefined)).toEqual(named('a', 'b', 'c'));
  });

  it('keeps the projects of the part', () => {
    expect(projectsOf(named('a', 'b', 'c'), parts, 'un')).toEqual(named('a', 'b'));
  });

  it('refuses a project that no part runs, or that two parts run', () => {
    expect(() => projectsOf(named('a', 'oublié'), parts, undefined)).toThrow('oublié');
    expect(() => projectsOf(named('a'), { un: ['a'], deux: ['a'] }, undefined)).toThrow('a');
  });

  it('refuses an unknown part, and a part left without a project', () => {
    expect(() => projectsOf(named('a'), parts, 'trois')).toThrow('trois');
    expect(() => projectsOf(named('a'), parts, 'deux')).toThrow('deux');
  });
});

describe('Playwright configurations', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const projects = async (config: 'e2e' | 'office', part = '') => {
    vi.resetModules();
    vi.stubEnv('CI', 'true');
    vi.stubEnv('E2E_PART', part);
    const { default: loaded } =
      config === 'e2e'
        ? await import('./playwright.config.ts')
        : await import('./playwright.office.config.ts');
    return (loaded.projects ?? []).map((project) => project.name);
  };

  it.each([
    ['e2e', E2E_PARTS],
    ['office', OFFICE_PARTS],
  ] as const)('%s: the parts together run every project once', async (config, all) => {
    const split: (string | undefined)[] = [];
    for (const part of Object.keys(all)) split.push(...(await projects(config, part)));
    expect(split.sort()).toEqual((await projects(config)).sort());
  });
});
