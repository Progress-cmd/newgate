// La page ne partage rien avec l'appli : ses couleurs recopient les jetons, et ce test les compare.
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(join(import.meta.dirname, path), 'utf8');

/** Variables d'un thème : le clair avant `@media (prefers-color-scheme: dark)`, le sombre dedans. */
function theme(css: string, dark: boolean): Map<string, string> {
  const at = css.indexOf('@media (prefers-color-scheme: dark)');
  const block = dark ? css.slice(at, css.indexOf('\n}', at)) : css.slice(0, at);
  return new Map(
    [...block.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [
      m[1] ?? '',
      (m[2] ?? '').replace(/\s+/g, ' ').trim(),
    ]),
  );
}

describe('viewer.css', () => {
  const css = read('viewer.css');
  const tokens = read('../../../../packages/ui/src/tokens.css');

  it.each([false, true])('copies the values of the design tokens (dark: %s)', (dark) => {
    const mine = [...theme(css, dark)].filter(([name]) => name.startsWith('--ng-'));
    expect(mine.length).toBeGreaterThanOrEqual(8);
    for (const [name, value] of mine)
      expect([name, value]).toEqual([name, theme(tokens, dark).get(name)]);
  });

  it('keeps the floating button opaque, and room under the image to scroll past it', () => {
    expect(css).toMatch(/\.floating \{[^}]*position: absolute/);
    expect(css).toMatch(/\.floating button \{[^}]*box-shadow:[^;]*var\(--ng-color-bg\)/);
    expect(css).toMatch(/#container\.image\.zoomable \{[^}]*padding-block-end:/);
  });

  it('has its own colour for the borders of controls', () => {
    expect(theme(css, false).get('--v-color-control')).toBe('#6b7280');
    expect(theme(css, true).get('--v-color-control')).toBe('#8b93a1');
  });
});
