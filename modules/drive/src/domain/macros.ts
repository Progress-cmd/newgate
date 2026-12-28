// Macros d'un document (D-125), reconnues à son contenu et non à son nom. C'est un signalement, pas une barrière :
// l'antivirus reste seul juge d'un contenu dangereux. Pur : sans I/O.

const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
/** Flux présent dans tout projet VBA : ancien `.doc` ou `.xls`, et `vbaProject.bin` des formats récents. */
const VBA_PROJECT = Buffer.from('_VBA_PROJECT', 'utf16le');
/** Types d'une feuille de macros Excel 4, la plus ancienne forme, sans projet VBA. */
const MACRO_SHEET = 'macrosheet';
/** Liste des types d'un document Office récent. */
const TYPES_ENTRY = '[content_types].xml';
/** Début de cette liste où chercher : elle tient en quelques Kio, et une plus grosse coûterait cher à relire. */
const TYPES_BYTES = 2 ** 20;

/** Cherche un repère au passage, même coupé entre deux morceaux. */
function createMarkFinder(mark: Buffer): {
  push: (chunk: Uint8Array) => void;
  found: () => boolean;
} {
  let tail: Buffer = Buffer.alloc(0);
  let found = false;
  return {
    push(chunk) {
      if (found) return;
      const seen = Buffer.concat([tail, chunk]);
      found = seen.includes(mark);
      // Copie : une tranche garderait tout le morceau en mémoire.
      tail = Buffer.from(seen.subarray(Math.max(0, seen.length - mark.length + 1)));
    },
    found: () => found,
  };
}

/** Reconnaît les macros d'un contenu, morceau par morceau. `name` : son nom dans l'archive qui le porte. */
export function createMacroFinder(name = ''): {
  push: (chunk: Uint8Array) => void;
  found: () => boolean;
} {
  if (name.toLowerCase() === TYPES_ENTRY) {
    const parts: Uint8Array[] = [];
    let kept = 0;
    return {
      push(chunk) {
        if (kept >= TYPES_BYTES) return;
        parts.push(Uint8Array.from(chunk.subarray(0, TYPES_BYTES - kept)));
        kept += chunk.length;
      },
      // Sans les octets nuls, un XML en UTF-16 se lit comme en UTF-8.
      found: () =>
        Buffer.concat(parts)
          .toString('latin1')
          .replaceAll('\0', '')
          .toLowerCase()
          .includes(MACRO_SHEET),
    };
  }
  const finder = createMarkFinder(VBA_PROJECT);
  let head: Buffer = Buffer.alloc(0);
  return {
    push(chunk) {
      if (head.length < OLE.length) {
        head = Buffer.concat([head, chunk.subarray(0, OLE.length - head.length)]);
      }
      if (head.equals(OLE)) finder.push(chunk);
    },
    found: finder.found,
  };
}

/** Macros d'un document LibreOffice, d'après les noms des entrées d'une même archive. */
export function createEntryNames(): { see: (name: string) => void; found: () => boolean } {
  let document = false;
  let scripts = false;
  return {
    see(name) {
      const path = name.replaceAll('\\', '/').toLowerCase();
      // Sans ce fichier, c'est une archive ordinaire, qui a le droit de ranger des scripts.
      document ||= path === 'mimetype';
      scripts ||=
        path === 'basic/script-lc.xml' ||
        /^scripts\/(?:python|beanshell|javascript|java)\/./.test(path);
    },
    found: () => document && scripts,
  };
}
