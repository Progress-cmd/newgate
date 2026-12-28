// Le champ de texte de l'éditeur (D-129) : CodeMirror dans un arbre à part (shadow root), où ses styles passent sans
// assouplir la CSP. Le texte y reste du texte : rien n'en est interprété.
import { defaultKeymap, history, historyKeymap, redo, undo } from '@codemirror/commands';
import { openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, highlightSpecialChars, keymap, lineNumbers } from '@codemirror/view';
import type { TextFormat } from '../../lib/api.ts';
import { formatMarkdown, type MarkdownFormat } from './markdown-commands.ts';

export interface TextViewOptions {
  text: string;
  /** Nom du champ pour un lecteur d'écran. */
  label: string;
  /** Textes de CodeMirror, de l'anglais vers la langue de la page. */
  phrases: Record<string, string>;
  readOnly: boolean;
  /** Couleurs, touches et boutons du Markdown. */
  markdown?: boolean;
  onEdit: () => void;
}

export interface TextView {
  element: HTMLElement;
  read: () => string;
  /** À la place de la sélection, comme une frappe. */
  insert: (text: string) => void;
  /** Bouton de mise en forme d'un Markdown. */
  format: (format: MarkdownFormat) => void;
  undo: () => void;
  redo: () => void;
  search: () => void;
  focus: () => void;
  setReadOnly: (readOnly: boolean) => void;
  destroy: () => void;
}

/** Ceux que CodeMirror ne montre pas de lui-même : ils changent aussi l'ordre des lettres, ou se cachent. */
const HIDDEN_CHARACTERS = /[\u202a-\u202c\u2060-\u2064\u2068]/g;

const control = {
  font: 'inherit',
  minHeight: '2.25rem',
  padding: '0.25rem 0.5rem',
  borderRadius: 'var(--ng-radius-sm)',
  border: '1px solid var(--ng-color-border)',
  backgroundColor: 'var(--ng-color-bg)',
  backgroundImage: 'none',
  color: 'var(--ng-color-text)',
};
const focused = { outline: '2px solid var(--ng-color-focus)', outlineOffset: '1px' };

const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--ng-color-text)', backgroundColor: 'var(--ng-color-bg)' },
  '&.cm-focused': { outline: 'none' },
  // Sous 1rem, un téléphone agrandit la page à la première touche.
  '.cm-scroller': { fontFamily: 'var(--ng-font-mono)', fontSize: '1rem', lineHeight: '1.5' },
  '.cm-content': { caretColor: 'var(--ng-color-text)', padding: '0.5rem 0' },
  '.cm-content:focus-visible': { outline: 'none' },
  '.cm-gutters': {
    backgroundColor: 'var(--ng-color-surface)',
    color: 'var(--ng-color-text-muted)',
    borderRight: '1px solid var(--ng-color-border)',
  },
  '.cm-specialChar': { color: 'var(--ng-color-danger-text)' },
  '.cm-searchMatch': {
    backgroundColor: 'var(--ng-color-tint)',
    outline: '1px solid var(--ng-color-accent)',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'var(--ng-color-accent)',
    color: 'var(--ng-color-accent-text)',
  },
  '.cm-panels': {
    backgroundColor: 'var(--ng-color-surface)',
    color: 'var(--ng-color-text)',
    fontFamily: 'var(--ng-font-sans)',
    fontSize: '1rem',
  },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--ng-color-border)' },
  '.cm-panel.cm-search': { padding: '0.25rem 3rem 0.25rem 0.5rem' },
  '.cm-panel.cm-search label': { fontSize: '0.875rem', display: 'inline-block' },
  '.cm-panel .cm-textfield': { ...control, width: 'min(16rem, 100%)', boxSizing: 'border-box' },
  '.cm-panel .cm-button': control,
  '.cm-panel :is(input, button):focus-visible': focused,
  // Un seul curseur : « tout sélectionner » ne servirait à rien.
  '.cm-panel.cm-search [name=select]': { display: 'none' },
  '.cm-panel.cm-search [name=close], .cm-dialog-close': {
    top: '0.25rem',
    right: '0.25rem',
    minWidth: '2.25rem',
    minHeight: '2.25rem',
    fontSize: '1.25rem',
    color: 'var(--ng-color-text)',
    cursor: 'pointer',
  },
});

const writing = (readOnly: boolean) => [
  EditorState.readOnly.of(readOnly),
  EditorView.editable.of(!readOnly),
  // Sans `contenteditable`, le champ sortirait du parcours au clavier.
  EditorView.contentAttributes.of(readOnly ? { tabindex: '0', 'aria-readonly': 'true' } : {}),
];

/** Vrai même en lecture seule : la touche est à nous. */
function applyFormat(view: EditorView, format: MarkdownFormat): boolean {
  if (!view.state.readOnly) view.dispatch(formatMarkdown(view.state, format));
  return true;
}

// Avant les touches de CodeMirror : Ctrl+I y élargit la sélection.
const markdownKeys = Prec.highest(
  keymap.of([
    { key: 'Mod-b', run: (view) => applyFormat(view, 'bold') },
    { key: 'Mod-i', run: (view) => applyFormat(view, 'italic') },
  ]),
);

export function createTextView(options: TextViewOptions): TextView {
  const element = document.createElement('div');
  const root = element.attachShadow({ mode: 'open' });
  const access = new Compartment();
  const language = new Compartment();
  const view = new EditorView({
    root,
    parent: root,
    state: EditorState.create({
      doc: options.text,
      extensions: [
        lineNumbers(),
        highlightSpecialChars({ addSpecialChars: HIDDEN_CHARACTERS }),
        history(),
        search({ top: true }),
        // Tab n'y est pas : la touche sort du champ, comme partout dans l'appli.
        keymap.of([...searchKeymap, ...historyKeymap, ...defaultKeymap]),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': options.label }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) options.onEdit();
        }),
        EditorState.phrases.of(options.phrases),
        options.markdown === true ? markdownKeys : [],
        language.of([]),
        access.of(writing(options.readOnly)),
        theme,
      ],
    }),
  });
  let destroyed = false;
  if (options.markdown === true) {
    void import('./markdown-language.ts').then(
      ({ markdownSupport }) => {
        if (!destroyed) view.dispatch({ effects: language.reconfigure(markdownSupport) });
      },
      () => undefined, // Sans couleurs, le texte s'écrit pareil.
    );
  }
  return {
    element,
    read: () => view.state.doc.toString(),
    insert(text) {
      if (view.state.readOnly) return;
      view.dispatch(view.state.replaceSelection(text), { userEvent: 'input' });
    },
    format: (format) => void applyFormat(view, format),
    undo: () => void undo(view),
    redo: () => void redo(view),
    search: () => void openSearchPanel(view),
    focus() {
      view.focus();
    },
    setReadOnly(readOnly) {
      if (view.state.readOnly !== readOnly) {
        view.dispatch({ effects: access.reconfigure(writing(readOnly)) });
      }
    },
    destroy() {
      destroyed = true;
      view.destroy();
      element.remove();
    },
  };
}

const LINE_ENDINGS = { lf: '\n', crlf: '\r\n', cr: '\r' };

/** Le texte tel que le serveur l'écrirait, pour une copie faite ici. */
export const encodeText = (text: string, { bom, lineEnding }: TextFormat): string =>
  (bom ? '\ufeff' : '') + text.replaceAll('\n', LINE_ENDINGS[lineEnding]);
