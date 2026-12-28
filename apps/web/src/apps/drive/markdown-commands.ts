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

/** Ce qui ouvre une ligne : citation et retrait, puis titre, puce ou numéro, et case à cocher. */
const OPENING =
  /^(\s*(?:>\s*)*)(?:(#{1,6})(?:[ \t]+|$)|([-+*]|\d{1,9}[.)])(?:[ \t]+(\[[ xX]\])?|$)[ \t]*)?/;
/** Un lien, pas une image. */
const LINK = /(?<!!)\[([^[\]]*)\]\(([^()\s]*)\)/g;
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

/** Ce qui se met en forme dans une sélection : une part par ligne, sans sa puce ni les blancs des bords. */
function spansToMark(state: EditorState): Span[] {
  const { from, to } = state.selection.main;
  return selectedLines(state).flatMap((line) => {
    let start = Math.max(from, openingOf(line).to);
    let end = Math.min(to, line.to);
    while (start < end && /\s/.test(state.sliceDoc(start, start + 1))) start += 1;
    while (end > start && /\s/.test(state.sliceDoc(end - 1, end))) end -= 1;
    return start < end ? [{ from: start, to: end }] : [];
  });
}

/** Un passage marqué, ses signes compris : `size` étoiles de chaque côté. */
interface Pair extends Span {
  size: number;
}

/** Quelles étoiles d'une ligne vont ensemble : une pour l'italique, deux pour le gras. */
function readStars(line: Line): { pairs: Pair[]; unclosed: Pair[] } {
  const pairs: Pair[] = [];
  const open: Pair[] = [];
  const start = openingOf(line).to - line.from;
  for (const { 0: run, index } of line.text.matchAll(/(?<!\\)\*+/g)) {
    if (index < start) continue;
    let from = line.from + index;
    const to = from + run.length;
    if (/\S/.test(line.text.charAt(index - 1))) {
      for (let last = open.at(-1); last !== undefined && from < to; last = open.at(-1)) {
        const size = last.size >= 2 && to - from >= 2 ? 2 : 1;
        pairs.push({ from: last.to - size, to: from + size, size });
        from += size;
        last.to -= size;
        last.size -= size;
        if (last.size === 0) open.pop();
      }
    }
    if (from < to && /\S/.test(line.text.charAt(index + run.length))) {
      open.push({ from, to, size: to - from });
    }
  }
  return { pairs, unclosed: open };
}

const unmark = ({ from, to, size }: Pair): ChangeSpec[] => [
  { from, to: from + size },
  { from: to - size, to },
];

/** Marque une part ; elle s'étend aux passages marqués qu'elle coupe, et absorbe ceux du même format. */
function mark(state: EditorState, span: Span, size: number): ChangeSpec[] {
  const { pairs } = readStars(state.doc.lineAt(span.from));
  let { from, to } = span;
  for (let grown = true; grown;) {
    grown = false;
    for (const pair of pairs) {
      const crosses = pair.from < to && pair.to > from;
      const inside = pair.from >= from && pair.to <= to;
      const around = pair.from + pair.size <= from && pair.to - pair.size >= to;
      if (!crosses || inside || around) continue;
      from = Math.min(from, pair.from);
      to = Math.max(to, pair.to);
      grown = true;
    }
  }
  const signs = '*'.repeat(size);
  return [
    { from, insert: signs },
    ...pairs
      .filter((pair) => pair.size === size && pair.from >= from && pair.to <= to)
      .flatMap(unmark),
    { from: to, insert: signs },
  ];
}

/** Sans sélection : finir ce qu'on vient de taper, sinon le passage ou le mot du curseur, sinon la place de taper. */
function emphasisAt(state: EditorState, at: number, size: 1 | 2): TransactionSpec {
  const line = state.doc.lineAt(at);
  const before = /\**$/.exec(line.text.slice(0, at - line.from))?.[0].length ?? 0;
  const after = /^\**/.exec(line.text.slice(at - line.from))?.[0].length ?? 0;
  const around = Math.min(before, after, 3);
  if (around > 0) {
    // Rien encore entre les signes.
    if (size === 2 ? around >= 2 : around % 2 === 1) {
      return {
        changes: [
          { from: at - size, to: at },
          { from: at, to: at + size },
        ],
      };
    }
  } else {
    const { pairs, unclosed } = readStars(line);
    const pair = pairs.find((one) => one.size === size && one.from < at && one.to > at);
    if (pair !== undefined) {
      return at < pair.to - after || after === 0
        ? { changes: unmark(pair) }
        : { selection: EditorSelection.cursor(pair.to) };
    }
    const blanks = /\s+$/.exec(line.text.slice(0, at - line.from))?.[0] ?? '';
    const ends = /^(?:\s|$)/.test(line.text.slice(at - line.from + after));
    if (after >= size && blanks !== '' && ends && unclosed.some((one) => one.size >= size)) {
      // Une espace avant les signes de fin empêcherait la mise en forme : elle passe après.
      return {
        changes: [
          { from: at - blanks.length, to: at },
          { from: at + size, insert: blanks },
        ],
        selection: EditorSelection.cursor(at + size),
      };
    }
    const word = state.wordAt(at);
    if (word !== null) {
      const changes = state.changes(mark(state, word, size));
      return {
        changes,
        selection: EditorSelection.cursor(changes.mapPos(at, at === word.from ? 1 : -1)),
      };
    }
  }
  return {
    changes: { from: at, insert: '*'.repeat(size * 2) },
    selection: EditorSelection.cursor(at + size),
  };
}

function emphasis(state: EditorState, size: 1 | 2): TransactionSpec {
  const { from, to } = state.selection.main;
  if (state.sliceDoc(from, to).trim() === '') return emphasisAt(state, to, size);
  // Une ligne de tableau entière : des étoiles autour le casseraient.
  const spans = spansToMark(state).filter(
    (span) => state.sliceDoc(span.from, span.from + 1) !== '|',
  );
  const first = spans[0];
  const last = spans.at(-1);
  if (first === undefined || last === undefined) return {};
  const marked = spans.map((span) => ({
    span,
    pair: readStars(state.doc.lineAt(span.from)).pairs.find(
      (one) => one.size === size && covers(one, span),
    ),
  }));
  const removing = marked.every(({ pair }) => pair !== undefined);
  const changes = state.changes(
    marked.flatMap(({ span, pair }) => {
      if (pair === undefined) return mark(state, span, size);
      return removing ? unmark(pair) : [];
    }),
  );
  return {
    changes,
    selection: EditorSelection.single(changes.mapPos(first.from, 1), changes.mapPos(last.to, -1)),
  };
}

const covers = (outer: Span, inner: Span) => outer.from <= inner.from && outer.to >= inner.to;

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
  const line = state.doc.lineAt(from);
  for (const { 0: all, 1: label = '', 2: url = '', index } of line.text.matchAll(LINK)) {
    const around = { from: line.from + index, to: line.from + index + all.length };
    // Au bord, le curseur est à côté du lien, pas dedans.
    if (
      !covers(around, { from, to }) ||
      (from === to && (from === around.from || to === around.to))
    ) {
      continue;
    }
    const kept = label !== '' ? label : url === PLACEHOLDER ? '' : url;
    return {
      changes: { ...around, insert: kept },
      selection: EditorSelection.single(around.from, around.from + kept.length),
    };
  }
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
