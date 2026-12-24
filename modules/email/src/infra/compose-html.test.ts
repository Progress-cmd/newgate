// Texte mis en forme de la rédaction (D-107) : liste blanche, texte simple tiré du HTML, bornes.
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterAll, describe, expect, it } from 'vitest';
import { type ComposedBody, createSanitizer } from './sanitize.ts';

const sanitizer = createSanitizer();
afterAll(() => sanitizer.close());

async function compose(html: string): Promise<ComposedBody> {
  const body = await sanitizer.compose(html);
  if (body === null) throw new Error('refus inattendu');
  return body;
}

const vectors = (file: string) =>
  JSON.parse(
    readFileSync(new URL(`../../../../tools/compat/mail/xss/${file}`, import.meta.url), 'utf8'),
  ) as string[];

const ALLOWED = new Set('a b blockquote br del div em i li ol p s strike strong u ul'.split(' '));

describe('compose', () => {
  it('keeps the formatting of the editor, and only it', async () => {
    const html =
      '<div>Un <strong>gras</strong>, <em>un <u>penché</u></em>, <s>rayé</s></div>' +
      '<ul><li><div>un</div></li></ul><ol><li><div>deux</div></li></ol>' +
      '<blockquote><div>cité</div></blockquote>' +
      '<div><a href="https://example.org/a?b=1&amp;c=2">lien</a></div>';
    expect(await compose(html)).toMatchObject({ html, formatted: true, simplified: false });
  });

  it('drops styles, classes, images and unknown elements, keeps their text, and says so', async () => {
    const { html, simplified } = await compose(
      '<h1 class="x">Titre</h1><div style="color:red" id="a">rouge<img src="https://x.test/p.png"></div>' +
        '<table><tr><td>case</td></tr></table><style>div{color:red}</style>',
    );
    expect(html).not.toMatch(/style|class|id=|img|table|h1|color/);
    expect(html).toContain('Titre');
    expect(html).toContain('rouge');
    expect(html).toContain('case');
    expect(simplified).toBe(true);
  });

  it('keeps web and mail links only', async () => {
    const { html } = await compose(
      '<div><a href="javascript:alert(1)">a</a><a href="data:text/html,x">b</a>' +
        '<a href="/relatif">c</a><a href="mailto:paul@example.org" target="_top" onclick="x()">d</a></div>',
    );
    expect(html).toBe('<div>abc<a href="mailto:paul@example.org">d</a></div>');
  });

  it('gives an empty line a height, whatever the reader', async () => {
    expect((await compose('<div>a</div><div></div><div>b</div>')).html).toBe(
      '<div>a</div><div><br></div><div>b</div>',
    );
  });

  it.each(['dompurify.json', 'newgate.json'])('lets nothing through from %s', async (file) => {
    for (const vector of vectors(file)) {
      const body = await sanitizer.compose(vector);
      if (body === null) continue;
      const { document } = new JSDOM(body.html).window;
      for (const element of document.body.querySelectorAll('*')) {
        expect(ALLOWED, vector).toContain(element.localName);
        for (const { name, value } of element.attributes) {
          expect(`${element.localName}@${name}`, vector).toBe('a@href');
          expect(value, vector).toMatch(/^(https?:\/\/|mailto:)/);
        }
      }
    }
  });

  it('answers null for a content nested too deep or too large', async () => {
    expect(await sanitizer.compose('<blockquote>'.repeat(200) + 'x')).toBeNull();
    expect(await sanitizer.compose('x'.repeat(2 * 2 ** 20 + 1))).toBeNull();
    // Peu de HTML, beaucoup de texte : chaque ligne reprend toutes ses marques de citation.
    const quoted = '<blockquote>'.repeat(90) + '<br>'.repeat(200_000);
    expect(await sanitizer.compose(quoted)).toBeNull();
  });
});

describe('plain text of a formatted message', () => {
  const text = async (html: string) => (await compose(html)).text;

  it('writes one line per line, empty ones included', async () => {
    expect(await text('<div>a</div><div></div><div></div><div>b<br>c</div>')).toBe('a\n\n\nb\nc');
    expect(await text('<p>a</p><p>b</p>')).toBe('a\nb');
  });

  it('keeps the space that ends the signature mark', async () => {
    expect(await text('<div>-- </div><div>Alice</div>')).toBe('-- \nAlice');
  });

  it('marks lists and quotes, one inside another', async () => {
    expect(
      await text(
        '<ul><li><div>un</div><ol><li><div>a</div></li><li><div>b</div></li></ol></li><li>deux</li></ul>',
      ),
    ).toBe('- un\n  1. a\n  2. b\n- deux');
    expect(
      await text(
        '<blockquote><div>a</div><div></div><blockquote><div>b</div></blockquote></blockquote><div>c</div>',
      ),
    ).toBe('> a\n>\n>> b\nc');
  });

  it('writes the address of a link, unless it is its text', async () => {
    expect(await text('<div>Voir <a href="https://example.org/x">la page</a>.</div>')).toBe(
      'Voir la page (https://example.org/x).',
    );
    expect(await text('<div><a href="https://example.org/">https://example.org</a></div>')).toBe(
      'https://example.org',
    );
    expect(await text('<div><a href="mailto:p@example.org">p@example.org</a></div>')).toBe(
      'p@example.org',
    );
  });
});

describe('a message without formatting', () => {
  const formatted = async (html: string) => (await compose(html)).formatted;

  it('is told apart: lines, quotes and bare addresses say the same as plain text', async () => {
    expect(await formatted('<div>a</div><blockquote><div>b</div></blockquote>')).toBe(false);
    expect(
      await formatted('<div><a href="https://example.org/">https://example.org</a></div>'),
    ).toBe(false);
    expect(await formatted('<div>a <strong>b</strong></div>')).toBe(true);
    expect(await formatted('<ul><li>a</li></ul>')).toBe(true);
    expect(await formatted('<div><a href="https://example.org/">ici</a></div>')).toBe(true);
  });
});
