import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, 'tokens.css'), 'utf8');

/** Couleurs `--ng-color-*` d'un bloc CSS, en hexadécimal. */
function colors(block: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const m of block.matchAll(/--ng-color-([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    found.set(m[1] ?? '', m[2] ?? '');
  }
  return found;
}

const darkStart = css.indexOf('@media (prefers-color-scheme: dark)');
const themes = {
  light: colors(css.slice(0, darkStart)),
  dark: colors(css.slice(darkStart)),
};

/** Luminance relative WCAG 2.2. */
function luminance(hex: string): number {
  const channel = (i: number): number => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('design tokens', () => {
  it('defines a dark theme', () => {
    expect(darkStart).toBeGreaterThan(0);
  });

  it('computes contrast like WCAG', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
  });

  describe.each(Object.entries(themes))('%s theme', (_name, theme) => {
    const color = (name: string): string => {
      const value = theme.get(name);
      if (value === undefined) throw new Error(`--ng-color-${name} manquant`);
      return value;
    };

    it.each([
      ['text', 'bg', 4.5],
      ['text', 'surface', 4.5],
      ['text-muted', 'bg', 4.5],
      ['text-muted', 'surface', 4.5],
      ['accent-text', 'accent', 4.5],
      // Liens : text-accent sur le fond.
      ['accent', 'bg', 4.5],
      // Élément courant : accent et texte sur la teinte.
      ['accent', 'tint', 4.5],
      ['text', 'tint', 4.5],
      ['text-muted', 'tint', 4.5],
      ['accent', 'surface', 4.5],
      ['focus', 'tint', 3],
      ['danger-text', 'surface', 4.5],
      ['danger-text', 'bg', 4.5],
      // Mentions d'avertissement (StatusBadge).
      ['warning-text', 'surface', 4.5],
      ['warning-text', 'bg', 4.5],
      // Bouton danger : on-danger sur danger.
      ['on-danger', 'danger', 4.5],
      // Boutons survolés.
      ['accent-text', 'accent-hover', 4.5],
      ['on-danger', 'danger-hover', 4.5],
      ['focus', 'bg', 3],
      ['focus', 'surface', 3],
      // Étoile d'un favori et icônes de type : des formes, pas du texte.
      ...['star', 'folder', 'document', 'spreadsheet', 'presentation', 'pdf', 'image', 'text']
        .map((type) => (type === 'star' ? 'star' : `type-${type}`))
        .flatMap((name) => ['bg', 'surface', 'tint'].map((on) => [name, on, 3] as const)),
    ] as const)('%s on %s ≥ %d:1', (fg, bg, min) => {
      expect(contrast(color(fg), color(bg))).toBeGreaterThanOrEqual(min);
    });
  });
});
