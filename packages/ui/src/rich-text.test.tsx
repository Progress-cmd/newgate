import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { RichText, type RichTextHandle, type RichTextLabels } from './rich-text.tsx';

const labels: RichTextLabels = {
  toolbar: 'Mise en forme',
  bold: 'Gras',
  italic: 'Italique',
  underline: 'Souligné',
  strike: 'Barré',
  bulletList: 'Liste à puces',
  orderedList: 'Liste numérotée',
  quote: 'Citation',
  link: 'Lien',
  clear: 'Retirer la mise en forme',
  linkAddress: 'Adresse du lien',
  linkInvalid: 'Adresse incorrecte',
  linkApply: 'Appliquer',
  linkRemove: 'Retirer le lien',
  cancel: 'Annuler',
};

function open(initialHtml = '', readOnly = false) {
  const onChange = vi.fn<(html: string) => void>();
  const ref = createRef<RichTextHandle>();
  const props = { initialHtml, labels, labelledBy: 'l', onChange, ref };
  const view = render(
    <>
      <span id="l">Message</span>
      <RichText {...props} readOnly={readOnly} />
    </>,
  );
  const last = () => onChange.mock.calls.at(-1)?.[0];
  return { onChange, last, handle: () => ref.current as RichTextHandle, view, props };
}
const field = () => screen.getByRole('textbox', { name: 'Message' });
const tool = (name: string) => screen.getByRole('button', { name });
const lines = () => [...field().children].map((line) => line.textContent);

describe('RichText', () => {
  it('is a named multiline field with one toolbar, without accessibility faults', async () => {
    const { onChange } = open('<div>Bonjour</div>');
    expect(field().getAttribute('aria-multiline')).toBe('true');
    expect(screen.getByRole('toolbar', { name: 'Mise en forme' })).toBeTruthy();
    const { violations } = await axe.run(document.body, { rules: { region: { enabled: false } } });
    expect(violations.map((v) => v.id)).toEqual([]);
    // Ouvrir un texte n'est pas le modifier.
    expect(onChange).not.toHaveBeenCalled();
  });

  it('formats what is typed after pressing a tool, and says which tools are on', async () => {
    const user = userEvent.setup();
    const { last, onChange } = open();
    await user.click(tool('Gras'));
    expect(tool('Gras').getAttribute('aria-pressed')).toBe('true');
    act(() => {
      field().focus();
    });
    await user.keyboard('oui');
    await waitFor(() => {
      expect(onChange).toHaveBeenCalled();
    });
    expect(last()).toBe('<div><strong>oui</strong></div>');
    await user.click(tool('Liste à puces'));
    expect(last()).toBe('<ul><li><div><strong>oui</strong></div></li></ul>');
    await user.click(tool('Retirer la mise en forme'));
    expect(tool('Liste à puces').getAttribute('aria-pressed')).toBe('false');
  });

  it('moves inside the toolbar with the arrows, a single Tab stop', async () => {
    const user = userEvent.setup();
    open();
    await user.tab();
    expect(document.activeElement).toBe(tool('Gras'));
    await user.keyboard('{ArrowRight}{ArrowRight}{End}');
    expect(document.activeElement).toBe(tool('Retirer la mise en forme'));
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(tool('Gras'));
    await user.tab();
    expect(document.activeElement).toBe(field());
  });

  it('keeps only what it knows how to write', () => {
    open(
      '<h1>Titre</h1>\n<p style="color:red">a <b>b</b><img src="x"></p>\n<div><br></div><div>c</div>',
    );
    expect(lines()).toEqual(['Titre', 'a b', '', 'c']);
    expect(field().querySelector('h1,p,[style],img[src]')).toBeNull();
  });

  it('adds a link, shows its real address, refuses a dangerous one', async () => {
    const user = userEvent.setup();
    const { last } = open();
    await user.click(tool('Lien'));
    const address = screen.getByLabelText('Adresse du lien');
    expect(document.activeElement).toBe(address);
    await user.type(address, 'javascript:alert(1){Enter}');
    expect(screen.getByText('Adresse incorrecte')).toBeTruthy();
    await user.clear(address);
    await user.type(address, 'example.org/a{Enter}');
    expect(last()).toBe('<div><a href="https://example.org/a">example.org/a</a></div>');
    expect(screen.queryByLabelText('Adresse du lien')).toBeNull();
    await user.click(tool('Lien'));
    await user.click(tool('Retirer le lien'));
    expect(last()).toBe('<div>example.org/a</div>');
  });

  it('cannot be changed while read-only, but stays readable', async () => {
    const user = userEvent.setup();
    const { onChange } = open('<div>fini</div>', true);
    await user.click(tool('Gras'));
    await user.click(tool('Liste à puces'));
    expect(onChange).not.toHaveBeenCalled();
    expect(field().getAttribute('contenteditable')).toBe('false');
    expect(field().getAttribute('aria-readonly')).toBe('true');
  });
});

describe('content written elsewhere', () => {
  it('has no line for the layout of its source, and keeps its own line breaks', () => {
    open('<ul>\n  <li>\n    <p>x</p>\n  </li>\n</ul><div>a<strong><br></strong>b</div>');
    expect(field().querySelectorAll('li > *')).toHaveLength(1);
    expect(field().querySelectorAll('br:not(.ProseMirror-trailingBreak)')).toHaveLength(1);
  });
});

describe('swapBlock', () => {
  const swap = (handle: RichTextHandle, from: string | null, to: string | null) => {
    let changed = false;
    act(() => {
      changed = handle.swapBlock(from, to);
    });
    return changed;
  };

  it('adds before the quoted message and its introduction, or at the end', () => {
    const { handle } = open(
      '<div></div><div></div><div>Bob a écrit :</div><blockquote><div>x</div></blockquote>',
    );
    expect(swap(handle(), null, '<div>-- </div><div>Alice</div>')).toBe(true);
    expect(lines()).toEqual(['', '', '-- ', 'Alice', '', 'Bob a écrit :', 'x']);
    // Retirée puis remise, au même endroit.
    swap(handle(), '<div>-- </div><div>Alice</div>', null);
    swap(handle(), null, '<div>-- </div><div>Alice</div>');
    expect(lines()).toEqual(['', '', '-- ', 'Alice', '', 'Bob a écrit :', 'x']);
  });

  it('adds at the end of a new message', () => {
    const { handle } = open('<div>a</div>');
    swap(handle(), null, '<div>b</div>');
    expect(lines()).toEqual(['a', '', 'b']);
  });

  it('knows its lines again after a save as plain text, which loses the link marks', () => {
    const { handle } = open('<div>a</div><div>Voir https://asso.test</div>');
    const signed = '<div>Voir <a href="https://asso.test">https://asso.test</a></div>';
    expect(swap(handle(), signed, '<div>b</div>')).toBe(true);
    expect(lines()).toEqual(['a', 'b']);
    // Un lien qui montre autre chose que son adresse, lui, compte.
    const { handle: other } = open('<div>ici</div>');
    expect(swap(other(), '<div><a href="https://asso.test">ici</a></div>', '<div>b</div>')).toBe(
      false,
    );
  });

  it('replaces the lines as long as nobody touched them', () => {
    const { handle } = open('<div>a</div><div>-- </div><div><b>Un</b></div>');
    expect(
      swap(
        handle(),
        '<div>-- </div><div><strong>Un</strong></div>',
        '<div>-- </div><div>Deux</div>',
      ),
    ).toBe(true);
    expect(lines()).toEqual(['a', '-- ', 'Deux']);
    expect(swap(handle(), '<div>-- </div><div>Un</div>', '<div>Trois</div>')).toBe(false);
    expect(lines()).toEqual(['a', '-- ', 'Deux']);
    expect(swap(handle(), '<div>-- </div><div>Deux</div>', null)).toBe(true);
    expect(lines()).toEqual(['a']);
  });
});
