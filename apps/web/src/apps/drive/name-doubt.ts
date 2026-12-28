// Noms qui peuvent faire croire à un autre (D6 de `docs/securite/drive.md`, D-125) : un avertissement, jamais un refus.
// Les contrôles qui inversent l'affichage sont, eux, refusés par le serveur. Un nom entier écrit dans un autre alphabet
// n'est pas signalé, même s'il ressemble à un mot connu : ce serait accuser les langues qui l'emploient.

export type NameDoubt = 'hidden' | 'scripts' | 'spaces';

/** Ne se voient jamais, ou se voient comme un vide. */
const INVISIBLE =
  // eslint-disable-next-line no-misleading-character-class
  /[\u00ad\u034f\u115f\u1160\u17b4\u17b5\u200b\u2028\u2029\u2060-\u2064\u206a-\u206f\u2800\u3164\ufeff\uffa0]/u;
/** Drapeaux de régions (Écosse, Bretagne…) : la seule bonne place des étiquettes invisibles. */
const FLAG = /\u{1f3f4}[\u{e0020}-\u{e007e}]+\u{e007f}/gu;
const TAG = /[\u{e0000}-\u{e007f}]/u;
/** Liant ou antiliant : utile en persan, en hindi ou entre deux émojis, jamais entre ces lettres-ci. */
const STRAY_JOINER =
  /(?:^|[\p{ASCII}\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}])[\u200c\u200d](?![\p{Script=Arabic}\p{Script=Syriac}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}])/u;
/** Variante d'affichage : utile derrière un émoji, un chiffre ou un idéogramme, pas derrière une lettre latine. */
const STRAY_VARIANT = /(?![0-9#*])[\p{ASCII}\p{Script=Latin}][\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/u;
/** Les mêmes en mongol, où elles sont courantes. */
const STRAY_MONGOLIAN = /(?<!\p{Script=Mongolian})[\u180b-\u180e]/u;
const DIRECTION_MARK = /[\u061c\u200e\u200f]/u;
/** U+061C est lui-même « arabe » : il ne se justifie pas tout seul. */
const RIGHT_TO_LEFT =
  /(?!\u061c)[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
/** De quoi repousser la vraie extension hors de la vue. */
const LONG_GAP = /\p{Zs}{3}/u;

const LATIN = /\p{Script=Latin}/u;
/** Lettres cyrilliques, grecques et arméniennes qu'on prend pour des latines. */
const LOOKALIKE = /[аеорсухѕіјһԁԛԝӏАВЕЅІЈКМНОРСТУХԌԚԜΑΒΕΖΗΙΚΜΝΟΡΤΥΧοϲϳոսօհցՕՍԼ]/u;
/**
 * Les autres : elles montrent d'elles-mêmes que le mot mélange deux alphabets (« PDFки », « VКонтакте », « λmax »).
 * « ν » n'est compté ni d'un côté ni de l'autre : il se confond avec « v », mais « νmax » est courant.
 */
const FOREIGN = /(?!ν)[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}]/u;

/** Ce qui peut tromper dans ce nom, ou null. */
export function nameDoubt(name: string): NameDoubt | null {
  if (
    INVISIBLE.test(name) ||
    TAG.test(name.replace(FLAG, '')) ||
    STRAY_JOINER.test(name) ||
    STRAY_VARIANT.test(name) ||
    STRAY_MONGOLIAN.test(name) ||
    (DIRECTION_MARK.test(name) && !RIGHT_TO_LEFT.test(name))
  ) {
    return 'hidden';
  }
  const mixed = name
    .split(/[^\p{L}\p{M}]+/u)
    .some(
      (word) =>
        LATIN.test(word) &&
        LOOKALIKE.test(word) &&
        !Array.from(word).some((letter) => FOREIGN.test(letter) && !LOOKALIKE.test(letter)),
    );
  if (mixed) return 'scripts';
  return LONG_GAP.test(name) ? 'spaces' : null;
}
