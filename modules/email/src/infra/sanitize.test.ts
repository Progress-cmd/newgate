// Assainissement des messages HTML (D-77) : corpus d'injections, CSS, images et bornes du worker.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterAll, describe, expect, it } from 'vitest';
import { createSanitizer, type SanitizeOptions } from './sanitize.ts';

const PIXEL = 'data:image/png;base64,iVBORw0KGgo=';
const sanitizer = createSanitizer();
afterAll(() => sanitizer.close());

const run = (html: string, opts: Partial<SanitizeOptions> = {}) =>
  sanitizer.sanitize(html, { cids: new Map(), remoteImages: false, ...opts });

async function clean(html: string, opts: Partial<SanitizeOptions> = {}): Promise<string> {
  const result = await run(html, opts);
  if ('textOnly' in result) throw new Error('texte seul inattendu');
  return result.html;
}

const vectors = (file: string) =>
  JSON.parse(
    readFileSync(new URL(`../../../../tools/compat/mail/xss/${file}`, import.meta.url), 'utf8'),
  ) as string[];

const FORBIDDEN =
  'script,svg,math,form,input,button,select,textarea,iframe,frame,frameset,object,embed,link,meta,base,template,noscript,video,audio,source,picture,map,area,dialog';
const FORBIDDEN_ATTRIBUTES =
  /^(on.*|srcset|ping|formaction|action|background|srcdoc|poster|data-.*)$/i;

/** Ce que le navigateur verrait du document rendu. */
function violations(html: string, remoteImages: boolean): string[] {
  const { document } = new JSDOM(html).window;
  const found = [...document.querySelectorAll(FORBIDDEN)].map((e) => e.localName);
  for (const element of document.querySelectorAll('*')) {
    for (const { name, value } of element.attributes) {
      if (FORBIDDEN_ATTRIBUTES.test(name)) found.push(`@${name}`);
      if (name === 'style' && /url\(|\\|expression|@import/i.test(value)) found.push(value);
      if (name === 'src') {
        const allowed = remoteImages
          ? /^(data:image\/(png|gif|jpeg|webp);base64,|https:\/\/)/
          : /^data:image\/(png|gif|jpeg|webp);base64,/;
        if (element.localName !== 'img' || !allowed.test(value)) found.push(`src=${value}`);
      }
      if (name === 'href') {
        if (element.localName !== 'a' || !/^(https?:\/\/|mailto:)/.test(value)) {
          found.push(`href=${value}`);
        }
        const rel = [element.getAttribute('rel'), element.getAttribute('target')];
        if (rel.join() !== 'noopener noreferrer,_blank') found.push(`rel=${rel.join()}`);
      }
    }
  }
  for (const style of document.querySelectorAll('style')) {
    if (/url\(|image-set|@import|@font-face|</i.test(style.textContent)) {
      found.push(style.textContent);
    }
  }
  return found;
}

describe('corpus', () => {
  it.each(['newgate.json', 'dompurify.json'])(
    'lets nothing through: %s',
    async (file) => {
      const all = vectors(file);
      expect(all.length).toBeGreaterThan(50);
      for (const vector of all) {
        for (const remoteImages of [false, true]) {
          const html = await clean(vector, { remoteImages, cids: new Map([['a', PIXEL]]) });
          expect(violations(html, remoteImages), vector).toEqual([]);
          // Relire la sortie ne fait rien réapparaître (mXSS).
          expect(violations(await clean(html, { remoteImages }), remoteImages), vector).toEqual([]);
        }
      }
    },
    120_000,
  );
});

describe('what a message keeps', () => {
  it('keeps layout, colours, links and lists', async () => {
    const html = await clean(
      '<html><head><title>T</title><style>p.a{color:red} @media (max-width:600px){p{font-size:12px}}</style></head>' +
        '<body bgcolor="#eee" style="margin:0"><table width="600"><tr><td colspan="2" align="center">' +
        '<p class="a" style="color:#123456;font-weight:bold">Bonjour é</p></td></tr></table>' +
        '<ul><li>un</li></ul><a href="https://x.test/a?b=1&c=2">lien</a></body></html>',
    );
    const { document } = new JSDOM(html).window;
    expect(document.body.getAttribute('bgcolor')).toBe('#eee');
    expect(document.querySelector('td')?.getAttribute('colspan')).toBe('2');
    expect(document.querySelector('table')?.getAttribute('width')).toBe('600');
    expect(document.querySelector('p')?.getAttribute('style')).toContain('#123456');
    expect(html).toContain('p.a{color:red}');
    expect(html).toContain('@media');
    expect(document.querySelector('a')?.getAttribute('href')).toBe('https://x.test/a?b=1&c=2');
    expect(document.body.textContent).not.toContain('T\n');
  });

  it('cuts a long word only when it does not fit, never the columns of a table', async () => {
    // `anywhere` réduirait la largeur minimale d'une cellule à une lettre.
    const html = await clean('<table><tr><th>Statut</th><td>Tâche</td></tr></table>');
    expect(html).toContain('overflow-wrap:break-word');
    expect(html).not.toContain('overflow-wrap:anywhere');
  });

  it('keeps the stylesheet of an Outlook message, hidden in a comment', async () => {
    const html = await clean(
      `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta name=Generator content="Microsoft Word 15"><style><!--
/* Font Definitions */
@font-face {font-family:Calibri; panose-1:2 15 5 2 2 2 4 3 2 4;}
/* Style Definitions */
p.MsoNormal, li.MsoNormal, div.MsoNormal {margin:0cm; font-size:11.0pt; font-family:"Calibri",sans-serif; mso-fareast-language:EN-US;}
a:link, span.MsoHyperlink {mso-style-priority:99; color:#0563C1; text-decoration:underline;}
@page WordSection1 {size:612.0pt 792.0pt; margin:70.85pt 70.85pt 70.85pt 70.85pt;}
div.WordSection1 {page:WordSection1;}
@list l0:level1 {mso-level-text:"\\F0B7"; font-family:Symbol;}
ol {margin-bottom:0cm;}
--></style><!--[if gte mso 9]><xml><o:shapedefaults v:ext="edit"/></xml><![endif]--></head><body lang=FR><div class=WordSection1><p class=MsoNormal>Bonjour<o:p></o:p></p></div></body></html>`,
    );
    expect(html).toContain('p.MsoNormal,li.MsoNormal,div.MsoNormal{margin:0cm;font-size:11.0pt');
    expect(html).toContain('ol{margin-bottom:0cm}');
    expect(html).not.toMatch(/@font-face|@page|@list|<!--/);
    expect(violations(html, false)).toEqual([]);
  });

  it('drops only the rule or declaration that holds an escape', async () => {
    const html = await clean(
      '<style>.sm\\:w{width:1px} p{color:red;font-family:"\\3c/style>"} @media (max-width:600px){.md\\:x{width:2px} h1{margin:0}}</style><p>x</p>',
    );
    expect(html).toContain('p{color:red}');
    expect(html).toContain('h1{margin:0}');
    expect(html).not.toContain('width:1px');
    expect(violations(html, false)).toEqual([]);
  });

  it('ignores the style of removed content', async () => {
    const html = await clean(
      '<svg><style>p{color:red}</style></svg><template><style>p{color:red}</style></template><noscript><style>p{color:red}</style></noscript><p>x</p>',
    );
    expect(html).not.toContain('color:red');
  });

  it('drops only the faulty declaration of a style', async () => {
    const html = await clean(
      '<p style="color:red;background:url(https://t.autre.test/a);margin:1px">x</p>',
    );
    expect(html).toContain('color:red;margin:1px');
    expect(html).not.toContain('autre.test');
  });

  it('shows an inline image of the same message, and only that one', async () => {
    const html = await clean(
      '<img src="cid:logo%40x"><img src="cid:autre"><img src="CID:logo@x">',
      {
        cids: new Map([['logo@x', PIXEL]]),
      },
    );
    const images = [...new JSDOM(html).window.document.querySelectorAll('img')];
    expect(images.map((i) => i.getAttribute('src'))).toEqual([PIXEL, null, PIXEL]);
  });

  it('loads remote images only when asked, always over https', async () => {
    const message = '<img src="http://t.autre.test/a.png" alt="photo">';
    const blocked = await run(message);
    expect(blocked).toMatchObject({ remoteImages: true });
    expect(await clean(message)).not.toContain('autre.test');
    expect(await clean(message, { remoteImages: true })).toContain('https://t.autre.test/a.png');
    expect(await run('<p>x</p>')).toMatchObject({ remoteImages: false });
  });

  it('gives a readable text', async () => {
    const result = await run(
      '<style>p{color:red}</style><h1>Titre</h1><p>Un  deux<br>trois</p><ul><li>a</li><li>b</li></ul><table><tr><td>x</td><td>y</td></tr></table><img alt="logo"><script>no</script>',
    );
    expect('text' in result && result.text).toBe(
      'Titre\n\nUn deux\ntrois\n\n- a\n- b\n\nx y\nlogo',
    );
  });
});

describe('limits', () => {
  it('survives a worker that runs out of memory after its time', () => {
    // Dans un processus à part : sans écouteur, l'événement arrêterait core.
    const script = `
      import { createSanitizer } from ${JSON.stringify(new URL('./sanitize.ts', import.meta.url).href)};
      let late = 0;
      const sanitizer = createSanitizer({
        timeoutMs: 1,
        onWorker: (worker) => {
          const terminate = worker.terminate.bind(worker);
          worker.terminate = () => {
            // Un worker déjà arrêté n'a plus d'écouteurs, et n'émet plus rien : l'erreur simulée
            // arrêterait ce processus, pas une vraie.
            if (worker.threadId !== -1) {
              late += 1;
              // Hors de l'appel, comme un vrai événement.
              process.nextTick(() => worker.emit('error', new Error('ERR_WORKER_OUT_OF_MEMORY')));
            }
            return terminate();
          };
        },
      });
      // Trop long pour le délai, trop petit pour épuiser la mémoire : le worker est encore vivant
      // quand l'erreur arrive. S'il est mort de lui-même (machine chargée), on recommence.
      for (let i = 0; i < 5 && late === 0; i += 1) {
        await sanitizer.sanitize('<p>a</p>'.repeat(20000), { cids: new Map(), remoteImages: false });
      }
      await sanitizer.close();
      console.log('vivant', late);`;
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', script],
      { encoding: 'utf8', timeout: 60_000 },
    );
    expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: 'vivant 1\n', stderr: '' });
  }, 60_000);

  it('falls back to text for a message that is too big or too deep, quickly', async () => {
    const started = Date.now();
    expect(await run('x'.repeat(50 * 2 ** 20))).toEqual({ textOnly: true });
    expect(await run('<div>'.repeat(10_000) + 'x')).toEqual({ textOnly: true });
    expect(Date.now() - started).toBeLessThan(5_000);
    // Le worker suivant répond : un message hostile ne coupe pas le service.
    expect(await clean('<p>ok</p>')).toContain('<p>ok</p>');
  });

  it('stops a message that takes too long, without failing the next ones', async () => {
    const impatient = createSanitizer({ timeoutMs: 1 });
    try {
      const results = await Promise.all([
        run('<p>a</p>'),
        impatient.sanitize('<p>b</p>'.repeat(50_000), { cids: new Map(), remoteImages: false }),
      ]);
      expect(results[1]).toEqual({ textOnly: true });
    } finally {
      await impatient.close();
    }
  });

  it('does not mix concurrent messages', async () => {
    const all = await Promise.all(
      Array.from({ length: 20 }, (_, i) => clean(`<p>message ${String(i)}</p>`)),
    );
    all.forEach((html, i) => {
      expect(html).toContain(`<p>message ${String(i)}</p>`);
    });
  });
});
