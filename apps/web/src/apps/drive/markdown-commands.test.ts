import { EditorSelection, EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { formatMarkdown, type MarkdownFormat } from './markdown-commands.ts';

/** Le texte et sa sélection, `⟦` et `⟧` pour ses bords, `|` pour un curseur seul. */
function parse(marked: string): EditorState {
  const cursor = marked.indexOf('|');
  const from = cursor >= 0 ? cursor : marked.indexOf('⟦');
  const to = cursor >= 0 ? cursor : marked.indexOf('⟧') - 1;
  return EditorState.create({
    doc: marked.replace(/[|⟦⟧]/g, ''),
    selection: EditorSelection.single(from, to),
  });
}
function show(state: EditorState): string {
  const { from, to, empty } = state.selection.main;
  const text = state.doc.toString();
  if (empty) return `${text.slice(0, from)}|${text.slice(from)}`;
  return `${text.slice(0, from)}⟦${text.slice(from, to)}⟧${text.slice(to)}`;
}
const apply = (format: MarkdownFormat, marked: string) => {
  const state = parse(marked);
  return show(state.update(formatMarkdown(state, format)).state);
};

describe('markdown commands (D-129)', () => {
  it.each<[MarkdownFormat, string, string]>([
    ['bold', 'un ⟦mot⟧ là', 'un **⟦mot⟧** là'],
    ['italic', 'un ⟦mot⟧ là', 'un *⟦mot⟧* là'],
    // Sans sélection : le mot du curseur, sinon la place de taper.
    ['bold', 'un m|ot là', 'un **m|ot** là'],
    ['bold', 'un | là', 'un **|** là'],
    ['italic', '|', '*|*'],
    // Les blancs des bords restent dehors : dedans, Markdown ne mettrait rien en forme.
    ['bold', 'un⟦ mot ⟧là', 'un **⟦mot⟧** là'],
  ])('puts %s around the text: %s', (format, before, after) => {
    expect(apply(format, before)).toBe(after);
  });

  it.each<[MarkdownFormat, string, string]>([
    ['bold', 'un **⟦mot⟧** là', 'un ⟦mot⟧ là'],
    ['bold', 'un ⟦**mot**⟧ là', 'un ⟦mot⟧ là'],
    ['bold', 'un **m|ot** là', 'un m|ot là'],
    ['bold', '**|**', '|'],
    ['italic', 'un *⟦mot⟧* là', 'un ⟦mot⟧ là'],
    ['italic', '***⟦mot⟧***', '**⟦mot⟧**'],
    ['bold', '***⟦mot⟧***', '*⟦mot⟧*'],
  ])('takes %s away when it is there: %s', (format, before, after) => {
    expect(apply(format, before)).toBe(after);
  });

  it('adds one to the other: a bold text is not an italic one', () => {
    expect(apply('italic', '**⟦mot⟧**')).toBe('***⟦mot⟧***');
    expect(apply('bold', '*⟦mot⟧*')).toBe('***⟦mot⟧***');
  });

  it('marks each line by itself, after its bullet or its title sign', () => {
    expect(apply('bold', '⟦- un\n\n1. deux\n## trois\n- [ ] quatre⟧')).toBe(
      '- **⟦un**\n\n1. **deux**\n## **trois**\n- [ ] **quatre⟧**',
    );
    expect(apply('bold', '- **⟦un**\n- **deux⟧**')).toBe('- ⟦un\n- deux⟧');
  });

  it('turns a line into a title, smaller at each press, then back into text', () => {
    expect(apply('heading', 'Été|')).toBe('# Été|');
    expect(apply('heading', '# Été|')).toBe('## Été|');
    expect(apply('heading', '## Été|')).toBe('### Été|');
    expect(apply('heading', '### Été|')).toBe('Été|');
    expect(apply('heading', '|')).toBe('# |');
    expect(apply('heading', '- Ét|é')).toBe('# Ét|é');
  });

  it.each<[MarkdownFormat, string, string]>([
    ['list', 'un|', '- un|'],
    ['list', '|', '- |'],
    ['list', '- un|', 'un|'],
    ['list', '⟦un\n\ndeux⟧', '- ⟦un\n\n- deux⟧'],
    ['list', '⟦- un\ndeux⟧', '⟦- un\n- deux⟧'],
    ['list', '- [x] un|', '- un|'],
    ['list', '2. un|', '- un|'],
    ['list', '  * un|', '  un|'],
    ['task', 'un|', '- [ ] un|'],
    ['task', '|', '- [ ] |'],
    ['task', '- un|', '- [ ] un|'],
    ['task', '- [ ] un|', 'un|'],
    // Une case cochée le reste quand les autres lignes le deviennent.
    ['task', '⟦- [x] un\ndeux⟧', '⟦- [x] un\n- [ ] deux⟧'],
  ])('makes a %s, or undoes it: %s', (format, before, after) => {
    expect(apply(format, before)).toBe(after);
  });

  it('makes a link, the part left to type selected', () => {
    expect(apply('link', 'voir ⟦le site⟧ ici')).toBe('voir [le site](⟦https://⟧) ici');
    expect(apply('link', 'voir ⟦https://example.org/a⟧')).toBe('voir [|](https://example.org/a)');
    expect(apply('link', 'voir |')).toBe('voir [|](https://)');
  });

  it('keeps the line endings and the signs of a text as they are', () => {
    expect(apply('bold', 'a_b ⟦c*d⟧')).toBe('a_b **⟦c*d⟧**');
  });
});
