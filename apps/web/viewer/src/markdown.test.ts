import { beforeEach, describe, expect, it, vi } from 'vitest';
import { showMarkdown } from './markdown.tsx';
import { TEXTS } from './texts.ts';

let target: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = '<div id="t"></div>';
  target = document.getElementById('t') as HTMLElement;
});
const show = (text: string) => {
  expect(showMarkdown(target, text, (key) => TEXTS.fr[key])).toBe(true);
  return target;
};
const all = (selector: string) => [...target.querySelectorAll(selector)];

describe('Markdown (D-127)', () => {
  it('formats titles, lists, tables, boxes and code', () => {
    show(
      '# Un\n\n## Deux\n\n1. a\n2. b\n\n| x | y |\n|---|--:|\n| 1 | ~~2~~ |\n\n- [x] fait\n- [ ] reste\n\n```js\nlet a;\n```\n',
    );
    expect(all('h1, h2').map((e) => e.textContent)).toEqual(['Un', 'Deux']);
    expect(all('ol > li')).toHaveLength(2);
    expect(all('table td').map((e) => e.textContent)).toEqual(['1', '2']);
    expect(all('del')).toHaveLength(1);
    expect(
      all('input').map((e) => [
        (e as HTMLInputElement).checked,
        e.ariaLabel ?? e.getAttribute('aria-label'),
      ]),
    ).toEqual([
      [true, 'Fait'],
      [false, 'À faire'],
    ]);
    expect(all('input:not([disabled])')).toHaveLength(0);
    expect(all('pre > code')[0]?.textContent).toBe('let a;\n');
  });

  it('shows the HTML of the file as text, and runs none of it', () => {
    show(
      '<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\na <b onclick="x()">gras</b>\n',
    );
    expect(all('script, img, b, iframe')).toHaveLength(0);
    expect(target.textContent).toContain('<script>alert(1)</script>');
    expect(target.textContent).toContain('onerror="alert(1)"');
  });

  it('loads no picture: its description stands for it', () => {
    show(
      '![un chat](https://traqueur.example/p.png "titre") ![](/x.png)\n\n![ref][a]\n\n[a]: https://b.example/c.png',
    );
    expect(all('img, picture, source, video')).toHaveLength(0);
    expect(all('.picture').map((e) => e.textContent)).toEqual([
      'Image : un chat',
      'Image',
      'Image : ref',
    ]);
    expect(target.innerHTML).not.toContain('traqueur.example');
  });

  it('opens web and mail links in a new tab, and says where they go', () => {
    show('[a](https://example.org/x) <http://example.org> [m](mailto:a@example.org)');
    expect(
      all('a').map((a) => [
        a.getAttribute('href'),
        a.getAttribute('target'),
        a.getAttribute('rel'),
        a.getAttribute('title'),
      ]),
    ).toEqual([
      ['https://example.org/x', '_blank', 'noopener noreferrer', 'https://example.org/x'],
      ['http://example.org', '_blank', 'noopener noreferrer', 'http://example.org'],
      ['mailto:a@example.org', '_blank', 'noopener noreferrer', 'mailto:a@example.org'],
    ]);
  });

  it('keeps the words of any other link, without the link', () => {
    show(
      '[a](javascript:alert(1)) [b](data:text/html,x) [c](autre.md) [d](//example.org) [e](file:///etc) [f](JaVaScRiPt:x) [g](&#x6A;avascript:x) [h](blob:x)',
    );
    expect(all('a')).toHaveLength(0);
    expect(target.textContent).toBe('a b c d e f g h');
  });

  it('follows links inside the document, without changing the address', () => {
    show(
      '[aller](#l%C3%A9t%C3%A9-2) [rien](#absent)\n\n# L’été\n\n## L’été\n\nnote[^1]\n\n[^1]: bas\n',
    );
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const before = location.href;
    const titles = all('h1, h2');
    expect(titles[0]?.id).not.toBe(titles[1]?.id);
    const link = all('a').find((a) => a.textContent === 'aller') as HTMLElement;
    link.click();
    expect(scroll.mock.contexts).toHaveLength(0);
    show('[aller](#lété-1)\n\n# Lété\n\n# Lété\n\nnote[^1]\n\n[^1]: bas\n');
    (all('a')[0] as HTMLElement).click();
    expect(scroll.mock.contexts[0]).toBe(all('h1')[1]);
    expect(document.activeElement).toBe(all('h1')[1]);
    (all('sup a')[0] as HTMLElement).click();
    expect((scroll.mock.contexts[1] as HTMLElement).tagName).toBe('LI');
    expect(location.href).toBe(before);
  });

  it('shows the properties at the top of a note as they are', () => {
    show('---\ntitle: Une note\ntags: [a]\n---\n\n# Titre\n');
    expect(all('pre')[0]?.textContent).toBe('title: Une note\ntags: [a]');
    expect(all('hr')).toHaveLength(0);
    expect(all('h1, h2').map((e) => e.textContent)).toEqual(['Titre']);
  });

  it('gives each title an anchor of its own, and leaves those of the notes alone', () => {
    show('# a\n# a\n# a-1\n# a\n\nnote[^1]\n\n[^1]: bas\n');
    const ids = all('[id]').map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(all('h1').map((e) => e.id)).toEqual(['doc-a', 'doc-a-1', 'doc-a-1-1', 'doc-a-2']);
    const described = all('sup a')[0]?.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(described)?.textContent).toBe('Notes');
  });

  // Peu d'octets, et des millions d'éléments ou de pas : chacun figeait la page de 3 à plus de 40 secondes.
  it.each<[string, string]>([
    ['des citations emboîtées', '>'.repeat(100_000) + ' a'],
    [
      'un tableau que ses lignes complètent',
      '|a'.repeat(1000) + '\n' + '|-'.repeat(1000) + '\n' + 'a\n'.repeat(1000),
    ],
    ['une longue suite d’étoiles', '*'.repeat(20_000) + 'a' + '*'.repeat(20_000)],
    ['des suites plus courtes, par centaines', ('*'.repeat(990) + 'a').repeat(100)],
    ['des milliers de suites de 199 étoiles', ('*'.repeat(199) + 'a').repeat(2400)],
    [
      'une longue adresse citée partout',
      `[a]: http://x/${'b'.repeat(20_000)}\n\n` + '[a] [a] [a]\n\n'.repeat(3000),
    ],
    ['des milliers de blocs de code', '```\n```\n'.repeat(10_000)],
  ])(
    'gives up, without raising, on what it cannot format: %s',
    { timeout: 10_000 },
    (_name, source) => {
      const start = performance.now();
      expect(showMarkdown(target, source, (key) => TEXTS.fr[key])).toBe(false);
      expect(performance.now() - start).toBeLessThan(8000);
      expect(target.childNodes).toHaveLength(0);
    },
  );

  it('formats a long ordinary document', () => {
    const table = '| a | b | c | d |\n|---|---|---|---|\n' + '| 1 | 2 | 3 | 4 |\n'.repeat(500);
    const code = '```\nligne\n```\n\n'.repeat(200);
    const links = '[a] '.repeat(200) + '\n\n[a]: https://example.org/une/adresse/ordinaire\n\n';
    show(`${table}\n${code}${links}${'*'.repeat(120)}\n`);
    expect(all('td')).toHaveLength(2000);
    expect(all('pre')).toHaveLength(200);
    expect(all('a')).toHaveLength(200);
  });
});
