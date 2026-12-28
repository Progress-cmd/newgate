// Des fichiers Markdown écrits exprès, ou très longs, occuperaient l'analyseur des minutes durant, et la page avec lui
// (origine opaque : pas de fil séparé). Il abandonne alors, et la page garde le texte brut (D-127).

/** Au-delà, la mise en forme bloquerait la page trop longtemps : le texte brut seul. */
export const MAX_FORMATTED_BYTES = 500_000;

/** Événements d'un même paragraphe : au-delà, l'analyseur les reparcourt à chaque signe et ne rend plus la main. */
const MAX_EVENTS = 20_000;
/** Étoiles, soulignés ou tildes à la suite : l'analyseur les apparie deux par deux, sans rendre la main. */
const LONG_RUN = 200;
/** Et toutes ensemble, sans compter les courtes : le temps croît avec leur total. */
const MAX_IN_RUNS = 20_000;
/** Cases de tableau : une ligne courte est complétée jusqu'à la largeur de l'en-tête. */
const MAX_CELLS = 20_000;
/** Caractères d'adresses et de titres, recopiés à chaque lien qui les cite. */
const MAX_CITED = 2_000_000;
/** Blocs qui défilent seuls, coûteux à afficher. */
const MAX_BOXES = 2_000;
const SIGNS = '!"#$%&\'()*+,-./0123456789:;<=>?@[\\]^_`{|}~';

/** Ce qu'il faut d'un nœud de l'arbre Markdown pour estimer ce qu'il coûtera à écrire. */
interface MarkdownNode {
  type: string;
  identifier?: string;
  url?: string;
  title?: string | null;
  align?: unknown[] | null;
  children?: MarkdownNode[];
}

/** Un petit fichier peut demander des millions d'éléments : on compte avant d'écrire. */
function checkSize(tree: MarkdownNode): void {
  const cited = new Map<string, number>();
  const references: string[] = [];
  let cells = 0;
  let boxes = 0;
  const visit = (node: MarkdownNode) => {
    const { type, identifier = '', children = [] } = node;
    if (type === 'definition') {
      const length = (node.url?.length ?? 0) + (node.title?.length ?? 0);
      cited.set(identifier, Math.max(cited.get(identifier) ?? 0, length));
    } else if (type === 'linkReference' || type === 'imageReference') references.push(identifier);
    else if (type === 'table') {
      const columns = Math.max(node.align?.length ?? 0, children[0]?.children?.length ?? 0);
      cells += columns * children.length;
      boxes += 1;
    } else if (type === 'code') boxes += 1;
    children.forEach(visit);
  };
  visit(tree);
  const copied = references.reduce((sum, name) => sum + (cited.get(name) ?? 0), 0);
  if (cells > MAX_CELLS || boxes > MAX_BOXES || copied > MAX_CITED) {
    throw new Error('page trop lourde');
  }
}

type Step = (code: number | null) => unknown;

/** Faux : l'analyseur ne rendrait pas la main. */
export function canBeParsed(source: string): boolean {
  let total = 0;
  for (const [run] of source.matchAll(/([*_~])\1{49,}/g)) {
    total += run.length;
    if (run.length >= LONG_RUN || total > MAX_IN_RUNS) return false;
  }
  return true;
}

/** Greffon : s'interrompt par une erreur au bout de `maxMs`, comptés depuis le début de l'analyse. */
export function giveUp(maxMs: number) {
  return function (this: { data(): object }) {
    const end = performance.now() + maxMs;
    const check = () => {
      if (performance.now() > end) throw new Error('mise en forme trop longue');
    };
    // Une construction qui ne reconnaît jamais rien : l'analyseur l'essaie avant les autres, à chaque signe.
    const watcher = (maxEvents: number) => {
      const construct = {
        name: 'giveUp',
        tokenize(
          this: { events: { length: number } },
          _effects: unknown,
          _ok: Step,
          nok: Step,
        ): Step {
          return (code) => {
            check();
            if (this.events.length > maxEvents) throw new Error('paragraphe trop long');
            return nok(code);
          };
        },
      };
      return {
        null: construct,
        ...Object.fromEntries(Array.from(SIGNS, (sign) => [sign.charCodeAt(0), construct])),
      };
    };
    const data = this.data() as { micromarkExtensions?: unknown[] };
    data.micromarkExtensions = [
      ...(data.micromarkExtensions ?? []),
      {
        document: watcher(Infinity),
        flow: watcher(Infinity),
        string: watcher(MAX_EVENTS),
        text: watcher(MAX_EVENTS),
      },
    ];
    // Puis une dernière fois avant d'écrire la page.
    return (tree: MarkdownNode) => {
      check();
      checkSize(tree);
    };
  };
}
