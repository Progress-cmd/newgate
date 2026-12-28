import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTextView, encodeText, type TextViewOptions } from './text-view.ts';

const views: ReturnType<typeof createTextView>[] = [];

function show(options: Partial<TextViewOptions> = {}) {
  const view = createTextView({
    text: 'un\ndeux',
    label: 'Texte de notes.txt',
    phrases: { Find: 'Rechercher', 'Control character': 'Caractère invisible' },
    readOnly: false,
    onEdit: vi.fn(),
    ...options,
  });
  views.push(view);
  document.body.append(view.element);
  const root = view.element.shadowRoot;
  const content = root?.querySelector<HTMLElement>('.cm-content');
  if (root === null || content === null || content === undefined) throw new Error('sans éditeur');
  return { view, root, content };
}

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  document.body.replaceChildren();
});

describe('text view', () => {
  it('shows the text as text in its own tree, named, with its line numbers', () => {
    const { root, content } = show({ text: '<b>gras</b>\ndeux' });
    expect(content.textContent).toContain('<b>gras</b>');
    expect(root.querySelector('b')).toBeNull();
    expect(content.getAttribute('role')).toBe('textbox');
    expect(content.getAttribute('aria-label')).toBe('Texte de notes.txt');
    expect(root.querySelector('.cm-lineNumbers')?.textContent).toContain('2');
    // Hors de l'arbre de la page : ses styles ne passent pas par une balise que la CSP refuse.
    expect(document.querySelector('.cm-content')).toBeNull();
  });

  it('tells each change, undoes and redoes it, and gives the text back', () => {
    const onEdit = vi.fn();
    const { view } = show({ onEdit });
    view.insert('zéro ');
    expect(view.read()).toBe('zéro un\ndeux');
    expect(onEdit).toHaveBeenCalledTimes(1);
    view.undo();
    expect(view.read()).toBe('un\ndeux');
    view.redo();
    expect(view.read()).toBe('zéro un\ndeux');
    expect(onEdit).toHaveBeenCalledTimes(3);
  });

  it('lets nothing be written while read only, and stays reachable by the keyboard', () => {
    const onEdit = vi.fn();
    const { view, content } = show({ onEdit });
    view.setReadOnly(true);
    expect(content.getAttribute('contenteditable')).toBe('false');
    expect(content.getAttribute('aria-readonly')).toBe('true');
    expect(content.tabIndex).toBe(0);
    view.insert('non');
    view.undo();
    expect(view.read()).toBe('un\ndeux');
    expect(onEdit).not.toHaveBeenCalled();
    view.setReadOnly(false);
    expect(content.getAttribute('contenteditable')).toBe('true');
    expect(content.getAttribute('aria-readonly')).toBeNull();
  });

  it('shows the characters that reorder or hide a text', () => {
    const { root } = show({ text: 'a\u202eb\u2066c\u200bd\u2060e' });
    expect(root.querySelectorAll('.cm-specialChar')).toHaveLength(4);
    expect(root.querySelector('.cm-specialChar')?.getAttribute('aria-label')).toMatch(
      /^Caractère invisible/,
    );
  });

  it('searches in the language of the page', () => {
    const { view, root } = show();
    view.search();
    expect(root.querySelector('input[name=search]')?.getAttribute('aria-label')).toBe('Rechercher');
  });

  it('leaves the Tab key to the browser', () => {
    const { content, view } = show();
    const tab = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    content.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    expect(view.read()).toBe('un\ndeux');
  });
});

describe('encodeText', () => {
  it.each([
    [{ bom: false, lineEnding: 'lf' }, 'a\nb'],
    [{ bom: false, lineEnding: 'crlf' }, 'a\r\nb'],
    [{ bom: true, lineEnding: 'cr' }, '\ufeffa\rb'],
  ] as const)('keeps the format %o of the file', (format, expected) => {
    expect(encodeText('a\nb', format)).toBe(expected);
  });

  describe('of a Markdown file', () => {
    const press = (target: HTMLElement, key: string) =>
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true }),
      );

    it('formats with the buttons and with Ctrl+B and Ctrl+I, in one step to undo', () => {
      const { view, content } = show({ text: 'mot', markdown: true });
      view.format('heading');
      expect(view.read()).toBe('# mot');
      view.undo();
      expect(view.read()).toBe('mot');
      expect(press(content, 'b')).toBe(false);
      expect(view.read()).toBe('**mot**');
      press(content, 'i');
      expect(view.read()).toBe('***mot***');
    });

    it('formats nothing while read only', () => {
      const { view, content } = show({ text: 'mot', markdown: true, readOnly: true });
      view.format('bold');
      press(content, 'b');
      expect(view.read()).toBe('mot');
    });

    it('writes no tag that was not typed', async () => {
      const { view, root, content } = show({ text: '# a\n', markdown: true });
      await vi.waitFor(() => {
        expect(root.querySelector('.cm-line span')).not.toBeNull();
      });
      const editor = EditorView.findFromDOM(content);
      const at = view.read().length;
      editor?.dispatch({ changes: { from: at, insert: '<div' }, selection: { anchor: at + 4 } });
      const handled = editor?.state
        .facet(EditorView.inputHandler)
        .some((handler) =>
          handler(editor, at + 4, at + 4, '>', () =>
            editor.state.update(editor.state.replaceSelection('>')),
          ),
        );
      expect(handled).toBe(false);
      expect(view.read()).toBe('# a\n<div');
    });

    it('leaves those keys alone in any other text', () => {
      const { view, content } = show({ text: 'mot' });
      press(content, 'b');
      press(content, 'i');
      expect(view.read()).toBe('mot');
    });

    it('colours the signs once their colours are there, the text staying the same', async () => {
      const source = '# Titre\n\n**gras** et <b>balise</b>';
      const { view, root } = show({ text: source, markdown: true });
      await vi.waitFor(() => {
        expect(root.querySelectorAll('.cm-line span').length).toBeGreaterThan(3);
      });
      expect(root.querySelector('b')).toBeNull();
      expect(view.read()).toBe(source);
      expect(show({ text: source }).root.querySelector('.cm-line span')).toBeNull();
    });
  });
});
