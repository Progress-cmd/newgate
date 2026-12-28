// Des fichiers Markdown écrits exprès, ou très longs, occuperaient l'analyseur des minutes durant, et la page avec lui
// (origine opaque : pas de fil séparé). Il abandonne alors, et la page garde le texte brut (D-127).

/** Événements d'un même paragraphe : au-delà, l'analyseur les reparcourt à chaque signe et ne rend plus la main. */
const MAX_EVENTS = 20_000;
const SIGNS = '!"#$%&\'()*+,-./0123456789:;<=>?@[\\]^_`{|}~';

type Step = (code: number | null) => unknown;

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
    return check;
  };
}
