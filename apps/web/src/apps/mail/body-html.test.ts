import { describe, expect, it } from 'vitest';
import { signatureBlock, startingBody, textToHtml } from './body-html.ts';

describe('text to HTML', () => {
  it('makes one line of each line, and lets no tag through', () => {
    expect(textToHtml('Bonjour <b>Alice</b> & "co"\n\nà <demain>')).toBe(
      '<div>Bonjour &lt;b&gt;Alice&lt;/b&gt; &amp; "co"</div><div></div><div>à &lt;demain&gt;</div>',
    );
    expect(textToHtml('')).toBe('<div></div>');
  });

  it('gives a tab the room it had', () => {
    expect(textToHtml('a\tb')).toBe('<div>a    b</div>');
  });

  it('turns quoted lines into quotes, nested as they were', () => {
    expect(textToHtml('Bob a écrit :\n> Oui\n>\n> > Alors ?\n>> Dis\n> Non\nfin')).toBe(
      '<div>Bob a écrit :</div><blockquote><div>Oui</div><div></div>' +
        '<blockquote><div>Alors ?</div><div>Dis</div></blockquote><div>Non</div></blockquote><div>fin</div>',
    );
  });

  it('stops nesting at a depth no reader needs', () => {
    const html = textToHtml(`${'>'.repeat(5_000)} fond`);
    expect(html.match(/<blockquote>/g)).toHaveLength(10);
    expect(html).toContain('&gt; fond');
  });
});

describe('starting body', () => {
  const signed = signatureBlock('<div>Alice</div>');

  it('leaves room above the signature, itself above the quote', () => {
    expect(startingBody('', signed)).toBe('<div></div><div></div><div>-- </div><div>Alice</div>');
    expect(startingBody('\n\nBob a écrit :\n> Oui', signed)).toBe(
      '<div></div><div></div><div>-- </div><div>Alice</div><div></div>' +
        '<div>Bob a écrit :</div><blockquote><div>Oui</div></blockquote>',
    );
  });

  it('changes nothing without a signature', () => {
    expect(signatureBlock(null)).toBeNull();
    expect(startingBody('\n\nBob', null)).toBe(textToHtml('\n\nBob'));
  });
});
