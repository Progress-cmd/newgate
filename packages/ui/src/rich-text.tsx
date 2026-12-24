// Éditeur de texte mis en forme (D-107), sur Tiptap. Chemin d'import à part (`@newgate/ui/rich-text`) :
// il ne se charge qu'avec l'écran qui écrit.
import { Editor, type JSONContent } from '@tiptap/core';
import { DOMParser as SchemaParser, type Node as DocNode } from '@tiptap/pm/model';
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from './button.tsx';
import { cx } from './class-names.ts';
import { Icon, type IconName } from './icon.tsx';
import { readable, RICH_TEXT_EXTENSIONS, SAFE_LINK } from './rich-text-schema.ts';

export interface RichTextLabels {
  toolbar: string;
  bold: string;
  italic: string;
  underline: string;
  strike: string;
  bulletList: string;
  orderedList: string;
  quote: string;
  link: string;
  clear: string;
  linkAddress: string;
  linkInvalid: string;
  linkApply: string;
  linkRemove: string;
  cancel: string;
}

export interface RichTextHandle {
  /** Au début du texte. */
  focus: () => void;
  /**
   * Remplace ces lignes, si elles y sont encore telles quelles ; sans lignes à remplacer, ajoute les
   * nouvelles avant le message cité, ou à la fin, sous une ligne vide. Faux si rien n'a changé.
   */
  swapBlock: (oldHtml: string | null, newHtml: string | null) => boolean;
}

export interface RichTextProps {
  /** Contenu de départ ; ensuite, l'éditeur fait foi. */
  initialHtml: string;
  labels: RichTextLabels;
  /** Identifiant du libellé visible du champ. */
  labelledBy: string;
  readOnly?: boolean;
  /** Pour quelques lignes : l'éditeur part moins haut, et grandit avec le texte. */
  short?: boolean;
  onChange: (html: string) => void;
  ref?: Ref<RichTextHandle>;
  className?: string;
}

const MARKS = ['bold', 'italic', 'underline', 'strike'] as const;
const NODES = ['bulletList', 'orderedList', 'blockquote'] as const;
type Active = Record<(typeof MARKS)[number] | (typeof NODES)[number], boolean> & {
  /** Adresse du lien sous le curseur. */
  link: string | null;
};

const activeIn = (editor: Editor): Active => ({
  ...(Object.fromEntries([...MARKS, ...NODES].map((name) => [name, editor.isActive(name)])) as Omit<
    Active,
    'link'
  >),
  link: editor.isActive('link')
    ? ((editor.getAttributes('link').href as string | null | undefined) ?? null)
    : null,
});

/** Lignes d'un fragment, dans le schéma de l'éditeur. */
function blocksOf(editor: Editor, html: string): DocNode[] {
  const { body } = new DOMParser().parseFromString(readable(html), 'text/html');
  const parsed = SchemaParser.fromSchema(editor.schema).parse(body, { preserveWhitespace: 'full' });
  return [...parsed.children];
}

/** Ligne qui introduit le message cité ou transféré, ou la fin du texte. */
function quoteIndex(blocks: readonly DocNode[]): number {
  const quote = blocks.findIndex(
    (block) => block.type.name === 'blockquote' || block.textContent.startsWith('----------'),
  );
  if (quote === -1) return blocks.length;
  const before = blocks[quote - 1];
  const introduced = blocks[quote]?.type.name === 'blockquote' && before?.textContent.trim() !== '';
  return introduced && before !== undefined ? quote - 1 : quote;
}

/** Ligne telle qu'on la lit : un lien qui montre sa propre adresse n'est que son texte. */
function shape(node: DocNode): string {
  if (!node.isTextblock) {
    return `${node.type.name}(${[...node.children].map((child) => shape(child)).join()})`;
  }
  const runs: { marks: string; text: string }[] = [];
  for (const child of node.children) {
    const text = child.text ?? child.type.name;
    const bare = (value: string) => value.replace(/^mailto:/i, '').replace(/\/$/, '');
    const marks = child.marks
      .filter(({ type, attrs }) => type.name !== 'link' || bare(String(attrs.href)) !== bare(text))
      .map((mark) => JSON.stringify(mark))
      .join();
    const last = runs.at(-1);
    if (last?.marks === marks) last.text += text;
    else runs.push({ marks, text });
  }
  return JSON.stringify(runs);
}

function swapBlock(editor: Editor, oldHtml: string | null, newHtml: string | null): boolean {
  const { doc, tr, schema } = editor.state;
  const blocks = [...doc.children];
  const next = newHtml === null ? [] : blocksOf(editor, newHtml);
  const old = oldHtml === null ? [] : blocksOf(editor, oldHtml).map(shape);
  if (old.length + next.length === 0) return false;
  let index: number;
  if (old.length > 0) {
    // La première : la nôtre est au-dessus de la citation, qui peut contenir la même.
    const shapes = blocks.map(shape);
    index = shapes.findIndex((_, i) => old.every((line, k) => shapes[i + k] === line));
    if (index === -1) return false;
  } else {
    // Une ligne pour écrire et une vide au-dessus, une vide avant la citation : seulement ce qui manque.
    const isEmpty = (i: number) => blocks[i]?.isTextblock === true && blocks[i].childCount === 0;
    const line = () => schema.nodes.paragraph?.create();
    index = quoteIndex(blocks);
    const quoted = index < blocks.length;
    if (quoted && isEmpty(index - 1) && index > 1) index -= 1;
    else if (quoted) next.push(...[line()].filter((node) => node !== undefined));
    const above = index === 0 ? 2 : index >= 2 && isEmpty(index - 1) ? 0 : 1;
    for (let i = 0; i < above; i++) {
      const node = line();
      if (node !== undefined) next.unshift(node);
    }
  }
  const at = blocks.slice(0, index).reduce((size, block) => size + block.nodeSize, 0);
  const end = blocks
    .slice(index, index + old.length)
    .reduce((position, block) => position + block.nodeSize, at);
  // Un document garde toujours une ligne.
  if (next.length === 0 && old.length === blocks.length) return false;
  editor.view.dispatch(next.length === 0 ? tr.delete(at, end) : tr.replaceWith(at, end, next));
  return true;
}

/** Adresse tapée : un domaine seul devient https, une adresse mail devient mailto. */
function linkFrom(typed: string): string | null {
  const value = typed.trim();
  if (value === '' || /\s/.test(value)) return null;
  const full = SAFE_LINK.test(value)
    ? value
    : /^[^@/:]+@[^@/:]+\.[^@/:]+$/.test(value)
      ? `mailto:${value}`
      : /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(value) || !value.includes('.')
        ? null
        : `https://${value}`;
  return full !== null && URL.canParse(full) ? full : null;
}

export function RichText({
  initialHtml,
  labels,
  labelledBy,
  readOnly = false,
  short = false,
  onChange,
  ref,
  className,
}: RichTextProps) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);
  const [start] = useState(initialHtml);
  const [active, setActive] = useState<Active | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);
  const linkId = useId();
  const changed = useEffectEvent((html: string) => {
    onChange(html);
  });
  const attributes = useEffectEvent(() => ({
    role: 'textbox',
    'aria-multiline': 'true',
    'aria-labelledby': labelledBy,
    'aria-readonly': String(readOnly),
    // Lecture seule : toujours atteignable au clavier, pour relire ce qui part.
    tabindex: '0',
    class: cx('ng-rich-text px-3 py-2 text-text', short ? 'min-h-32' : 'min-h-72'),
  }));

  // Avant la peinture : le focus demandé par l'écran trouve l'éditeur en place.
  useLayoutEffect(() => {
    if (host.current === null) return undefined;
    const created = new Editor({
      element: host.current,
      extensions: RICH_TEXT_EXTENSIONS,
      content: readable(start),
      parseOptions: { preserveWhitespace: 'full' },
      // La CSP interdit les styles injectés : ils sont dans theme.css.
      injectCSS: false,
      editorProps: { attributes: () => attributes() },
      onUpdate: ({ editor: current }) => {
        changed(current.getHTML());
      },
      onTransaction: ({ editor: current }) => {
        setActive(activeIn(current));
      },
    });
    editor.current = created;
    return () => {
      editor.current = null;
      created.destroy();
    };
  }, [start]);

  useEffect(() => {
    // Sans avertir : changer l'état n'est pas changer le texte.
    editor.current?.setEditable(!readOnly, false);
  }, [readOnly]);

  useImperativeHandle(ref, () => ({
    focus: () => {
      editor.current?.commands.focus('start');
    },
    swapBlock: (oldHtml, newHtml) =>
      editor.current !== null && swapBlock(editor.current, oldHtml, newHtml),
  }));

  const closeLink = () => {
    setLinking(null);
    setWrong(false);
    editor.current?.commands.focus();
  };
  const applyLink = () => {
    const href = linkFrom(linking ?? '');
    const current = editor.current;
    if (href === null || current === null) {
      setWrong(true);
      return;
    }
    const chain = current.chain().focus().extendMarkRange('link');
    if (current.state.selection.empty && !current.isActive('link')) {
      // Rien de sélectionné : l'adresse sert de texte.
      const text: JSONContent = {
        type: 'text',
        text: (linking ?? '').trim(),
        marks: [{ type: 'link', attrs: { href } }],
      };
      chain.insertContent(text).run();
    } else chain.setLink({ href }).run();
    setLinking(null);
    setWrong(false);
  };

  const tools: Tool[] = [
    ...MARKS.map((name): Tool => ({
      icon: name,
      label: labels[name],
      on: active?.[name] ?? false,
      act: (current) => current.chain().focus().toggleMark(name).run(),
    })),
    {
      icon: 'list',
      label: labels.bulletList,
      on: active?.bulletList ?? false,
      act: (current) => current.chain().focus().toggleBulletList().run(),
    },
    {
      icon: 'list-numbered',
      label: labels.orderedList,
      on: active?.orderedList ?? false,
      act: (current) => current.chain().focus().toggleOrderedList().run(),
    },
    {
      icon: 'quote',
      label: labels.quote,
      on: active?.blockquote ?? false,
      act: (current) => current.chain().focus().toggleBlockquote().run(),
    },
    {
      icon: 'link',
      label: labels.link,
      on: (active?.link ?? null) !== null,
      act: () => {
        setLinking(active?.link ?? '');
      },
    },
    {
      icon: 'plain',
      label: labels.clear,
      act: (current) => current.chain().focus().unsetAllMarks().clearNodes().run(),
    },
  ];

  return (
    <div className={cx('min-w-0 rounded-md border border-border bg-bg', className)}>
      <Toolbar
        label={labels.toolbar}
        disabled={readOnly}
        tools={tools}
        onUse={(tool) => {
          if (editor.current !== null && !readOnly) tool.act(editor.current);
        }}
      />
      {linking !== null && !readOnly && (
        <div className="flex flex-wrap items-end gap-2 border-b border-border p-2">
          <div className="flex min-w-0 grow flex-col gap-1">
            <label htmlFor={linkId} className="text-sm font-medium">
              {labels.linkAddress}
            </label>
            <input
              id={linkId}
              ref={(input) => {
                input?.focus();
              }}
              value={linking}
              inputMode="url"
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={wrong || undefined}
              aria-describedby={wrong ? `${linkId}-error` : undefined}
              className="w-full min-w-0 rounded-md border border-border bg-bg px-3 py-2 text-text"
              onChange={(e) => {
                setLinking(e.target.value);
                setWrong(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  applyLink();
                } else if (e.key === 'Escape') {
                  // Ni le dialogue autour, ni l'écran.
                  e.preventDefault();
                  e.stopPropagation();
                  closeLink();
                }
              }}
            />
            {wrong && (
              <p id={`${linkId}-error`} className="text-sm text-danger-text">
                {labels.linkInvalid}
              </p>
            )}
          </div>
          <Button onClick={applyLink}>{labels.linkApply}</Button>
          {active?.link != null && (
            <Button
              variant="secondary"
              onClick={() => {
                editor.current?.chain().focus().extendMarkRange('link').unsetLink().run();
                closeLink();
              }}
            >
              {labels.linkRemove}
            </Button>
          )}
          <Button variant="ghost" onClick={closeLink}>
            {labels.cancel}
          </Button>
        </div>
      )}
      {linking === null && active?.link != null && (
        // La vraie adresse, avant l'envoi : le texte d'un lien peut en montrer une autre.
        <p className="border-b border-border px-3 py-1 text-sm text-muted [overflow-wrap:anywhere]">
          {labels.link} : <bdi>{active.link}</bdi>
        </p>
      )}
      <div ref={host} />
    </div>
  );
}

interface Tool {
  icon: IconName;
  label: string;
  on?: boolean;
  act: (editor: Editor) => void;
}

/** Barre d'outils : un seul arrêt de Tab, puis les flèches (ARIA APG). */
function Toolbar({
  label,
  tools,
  disabled,
  onUse,
}: {
  label: string;
  tools: readonly Tool[];
  disabled: boolean;
  onUse: (tool: Tool) => void;
}): ReactNode {
  const [current, setCurrent] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent) => {
    const last = tools.length - 1;
    const next = {
      ArrowRight: current === last ? 0 : current + 1,
      ArrowLeft: current === 0 ? last : current - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setCurrent(next);
    bar.current?.querySelectorAll<HTMLElement>('button')[next]?.focus();
  };
  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={label}
      tabIndex={-1}
      className="flex flex-wrap gap-0.5 border-b border-border p-1 max-sm:gap-0"
      onKeyDown={move}
    >
      {tools.map((tool, index) => (
        <button
          key={tool.icon}
          type="button"
          title={tool.label}
          aria-label={tool.label}
          aria-pressed={tool.on}
          aria-disabled={disabled || undefined}
          tabIndex={index === current ? 0 : -1}
          className={cx(
            'inline-flex h-10 w-10 items-center max-sm:w-9.5 justify-center rounded-md text-text hover:bg-surface',
            'aria-disabled:cursor-not-allowed aria-disabled:opacity-60',
            tool.on === true && 'bg-tint text-accent',
          )}
          // Le texte garde sa sélection quand on clique sur un outil.
          onMouseDown={(e) => {
            e.preventDefault();
          }}
          onFocus={() => {
            setCurrent(index);
          }}
          onClick={() => {
            onUse(tool);
          }}
        >
          <Icon name={tool.icon} />
        </button>
      ))}
    </div>
  );
}
