// Boutons du Markdown (D-129) : ils n'écrivent que les signes du format, à la place de la personne, et les retirent au
// second appui. Le reste du texte n'est jamais touché.
import {
  type ChangeSpec,
  EditorSelection,
  type EditorState,
  type Line,
  type TransactionSpec,
} from '@codemirror/state';

export type MarkdownFormat = 'bold' | 'italic' | 'heading' | 'list' | 'task' | 'link';

/** Ce qui ouvre une ligne : retrait, puis titre, puce ou numéro, et case à cocher. */
const OPENING = /^(\s*)(?:(#{1,6})(?:[ \t]+|$)|([-+*]|\d{1,9}[.)])(?:[ \t]+(\[[ xX]\])?|$)[ \t]*)?/;
const URL_ONLY = /^(?:https?:\/\/|mailto:)\S+$/i;
const PLACEHOLDER = 'https://';

function openingOf(line: Line) {
  const [all, indent = '', title = '', bullet = '', task] = OPENING.exec(line.text) ?? [''];
  return {
    from: line.from + indent.length,
    to: line.from + all.length,
    level: title.length,
    item: /^[-+*]$/.test(bullet) && task === undefined,
    task: task !== undefined,
  };
}

/** Lignes touchées par la sélection ; les vides restent vides, sauf si elle ne contient qu'elles. */
function selectedLines(state: EditorState): Line[] {
  const { from, to } = state.selection.main;
  const lines: Line[] = [];
  for (let at = from; at <= to;) {
    const line = state.doc.lineAt(at);
    // Une sélection qui s'arrête au début d'une ligne ne la contient pas.
    if (line.from < to || lines.length === 0) lines.push(line);
    at = line.to + 1;
  }
  const written = lines.filter((line) => line.text.trim() !== '');
  return written.length > 0 ? written : lines.slice(0, 1);
}

interface Span {
  from: number;
  to: number;
}

/** Ce qui se met en forme : une part par ligne, sans sa puce ni les blancs des bords ; sinon le mot du curseur. */
function spansToMark(state: EditorState): Span[] {
  const { from, to, empty } = state.selection.main;
  if (empty) return [state.wordAt(from) ?? { from, to }];
  const spans = selectedLines(state).flatMap((line) => {
    let start = Math.max(from, openingOf(line).to);
    let end = Math.min(to, line.to);
    while (start < end && /\s/.test(state.sliceDoc(start, start + 1))) start += 1;
    while (end > start && /\s/.test(state.sliceDoc(end - 1, end))) end -= 1;
    return start < end ? [{ from: start, to: end }] : [];
  });
  return spans.length > 0 ? spans : [{ from: to, to }];
}

/** Étoiles de part et d'autre d'une part, qu'elles soient dans la sélection ou juste autour. */
function starsAround(state: EditorState, { from, to }: Span) {
  const line = state.doc.lineAt(from);
  const text = line.text.slice(from - line.from, to - line.from);
  const onlyStars = /^\**$/.test(text);
  const inside = (found: RegExpExecArray | null) => (onlyStars ? 0 : (found?.[0].length ?? 0));
  const open = from + inside(/^\*+/.exec(text));
  const close = to - inside(/\*+$/.exec(text));
  const before = /\**$/.exec(line.text.slice(0, open - line.from))?.[0].length ?? 0;
  const after = /^\**/.exec(line.text.slice(close - line.from))?.[0].length ?? 0;
  return { open, close, count: Math.min(before, after, 3) };
}

function emphasis(state: EditorState, size: 1 | 2): TransactionSpec {
  const spans = spansToMark(state).map((span) => ({ ...span, ...starsAround(state, span) }));
  // Une étoile : italique ; deux : gras ; trois : les deux.
  const marked = ({ count }: { count: number }) => (size === 2 ? count >= 2 : count % 2 === 1);
  const removing = spans.every(marked);
  const signs = '*'.repeat(size);
  const changes = state.changes(
    spans.flatMap((span): ChangeSpec[] => {
      if (removing) {
        return [
          { from: span.open - size, to: span.open },
          { from: span.close, to: span.close + size },
        ];
      }
      return marked(span)
        ? []
        : [
            { from: span.from, insert: signs },
            { from: span.to, insert: signs },
          ];
    }),
  );
  const { from, to, empty } = state.selection.main;
  const first = spans[0]?.from ?? from;
  const last = spans.at(-1)?.to ?? to;
  if (empty) {
    // Rien entre les signes : le curseur s'y place, prêt à taper.
    const at =
      first === last && !removing
        ? changes.mapPos(from, -1) + size
        : changes.mapPos(from, from === first ? 1 : -1);
    return { changes, selection: EditorSelection.cursor(at) };
  }
  return {
    changes,
    selection: EditorSelection.single(changes.mapPos(first, 1), changes.mapPos(last, -1)),
  };
}

function openings(state: EditorState, format: 'heading' | 'list' | 'task'): TransactionSpec {
  const lines = selectedLines(state).map(openingOf);
  const level = lines[0]?.level ?? 0;
  const removing =
    format === 'heading'
      ? level >= 3
      : lines.every((line) => line[format === 'list' ? 'item' : 'task']);
  const wanted = { heading: `${'#'.repeat(level + 1)} `, list: '- ', task: '- [ ] ' }[format];
  const changes = state.changes(
    lines.flatMap((line): ChangeSpec[] => {
      const already = (format === 'list' && line.item) || (format === 'task' && line.task);
      if (already && !removing) return [];
      return [{ from: line.from, to: line.to, insert: removing ? '' : wanted }];
    }),
  );
  const { anchor, head } = state.selection.main;
  return {
    changes,
    selection: EditorSelection.single(changes.mapPos(anchor, 1), changes.mapPos(head, 1)),
  };
}

function link(state: EditorState): TransactionSpec {
  const { from, to } = state.selection.main;
  const text = state.sliceDoc(from, to);
  const address = URL_ONLY.test(text);
  const insert = address ? `[](${text})` : `[${text}](${PLACEHOLDER})`;
  // Ce qui reste à écrire : le texte du lien, ou son adresse.
  const url = from + insert.length - 1;
  return {
    changes: { from, to, insert },
    selection:
      address || text === ''
        ? EditorSelection.cursor(from + 1)
        : EditorSelection.single(url - PLACEHOLDER.length, url),
  };
}

export function formatMarkdown(state: EditorState, format: MarkdownFormat): TransactionSpec {
  const spec =
    format === 'bold'
      ? emphasis(state, 2)
      : format === 'italic'
        ? emphasis(state, 1)
        : format === 'link'
          ? link(state)
          : openings(state, format);
  return { ...spec, userEvent: 'input', scrollIntoView: true };
}
