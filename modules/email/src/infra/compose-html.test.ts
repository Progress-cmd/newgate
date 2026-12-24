// Texte mis en forme de la rédaction (D-107) : liste blanche, texte simple tiré du HTML, bornes.
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterAll, describe, expect, it } from 'vitest';
import { type ComposedBody, createSanitizer } from './sanitize.ts';

// Délai plus long qu'en service : ici se jugent le contenu et les tailles, sur une machine de CI chargée.
const sanitizer = createSanitizer({ timeoutMs: 60_000 });
afterAll(() => sanitizer.close());

async function compose(html: string): Promise<ComposedBody> {
  const body = await sanitizer.compose(html);
  if (typeof body === 'string') throw new Error(`refus inattendu : ${body}`);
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
      if (typeof body === 'string') continue;
      const { document } = new JSDOM(body.html).window;
      for (const element of document.body.querySelectorAll('*')) {
        expect(ALLOWED, vector).toContain(element.localName);
        for (const { name, value } of element.attributes) {
          const safe = { 'a@href': /^(https?:\/\/|mailto:)/, 'ol@start': /^\d{1,9}$/ };
          expect(Object.keys(safe), vector).toContain(`${element.localName}@${name}`);
          expect(value, vector).toMatch(name === 'href' ? safe['a@href'] : safe['ol@start']);
        }
      }
    }
  });

  it('says that a content is nested too deep or too large', async () => {
    expect(await sanitizer.compose('<blockquote>'.repeat(200) + 'x')).toBe('too-large');
    expect(await sanitizer.compose('x'.repeat(2 * 2 ** 20 + 1))).toBe('too-large');
    // Peu de HTML, beaucoup de texte : chaque ligne reprend toutes ses marques de citation.
    const quoted = '<blockquote>'.repeat(90) + '<br>'.repeat(200_000);
    expect(await sanitizer.compose(quoted)).toBe('too-large');
  });

  it('accepts a long forwarded text, whose tags weigh more than its lines', async () => {
    const html = `<blockquote>${'<div>&lt;a&gt;12345&lt;/a&gt;</div>'.repeat(35_000)}</blockquote>`;
    expect(html.length).toBeGreaterThan(1_000_000);
    expect((await compose(html)).text.split('\n')).toHaveLength(35_000);
  });

  it('keeps the first number of a list, and nothing else in its place', async () => {
    const list = (start: string) => `<ol start="${start}"><li>a</li><li>b</li></ol>`;
    expect(await compose(list('24'))).toMatchObject({ html: list('24'), text: '24. a\n25. b' });
    for (const start of ['-3', '1e9', 'x', '99999999999']) {
      expect(await compose(list(start))).toMatchObject({
        html: '<ol><li>a</li><li>b</li></ol>',
        text: '1. a\n2. b',
      });
    }
    expect((await compose('<div start="4">a</div>')).html).toBe('<div>a</div>');
  });

  it('says that a formatting carried by a style is lost', async () => {
    expect(await compose('<div><span style="font-weight:bold">URGENT</span></div>')).toMatchObject({
      ...{ html: '<div>URGENT</div>', simplified: true },
    });
    expect((await compose('<div><span>calme</span></div>')).simplified).toBe(false);
  });

  it('keeps apart the texts of blocks it does not know', async () => {
    const { text, simplified } = await compose(
      '<h1>Titre</h1><h2>Sous</h2><table><tr><td>Nom</td><td>Prix</td></tr><tr><td>A</td><td>10</td></tr></table><pre>x\ny</pre>',
    );
    expect(text).toBe('Titre\nSous\nNom Prix \nA 10 \nx\ny');
    expect(simplified).toBe(true);
  });

  it('keeps aligned spaces visible for the recipient, and plain in the text', async () => {
    const { html, text } = await compose('<div><b>a</b>   b</div><div>  c</div><div>d e</div>');
    expect(html).toBe('<div><b>a</b>&nbsp;&nbsp; b</div><div>&nbsp; c</div><div>d e</div>');
    expect(text).toBe('a   b\n  c\nd e');
    // Enregistrer de nouveau ne change plus rien.
    expect(await compose(html)).toMatchObject({ html, text });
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

  it('says everything the formatted text says, even a text lost in a list', async () => {
    expect(await text('<ul>IBAN<b>x</b><li>a</li></ul>')).toBe('IBANx\n- a');
  });

  it('reads no line in the layout of the source', async () => {
    expect(await text('<p>a</p>\n  <p>b</p>\n')).toBe('a\nb');
    expect(await text('<ul>\n  <li>\n    <p>x</p>\n  </li>\n</ul>')).toBe('- x');
    expect(await text('<div>un\n    deux</div>')).toBe('un deux');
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
