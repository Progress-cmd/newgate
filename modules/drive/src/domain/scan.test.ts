// Oracle de D-90 : le tableau des règles d'accès, recopié du texte de la décision, une ligne par
// (statut, raison, libéré, usage), sans reprendre la logique de l'implémentation.
import { describe, expect, it } from 'vitest';
import {
  type ContentUse,
  scanAccess,
  type ScanReason,
  type ScanRefusal,
  type ScanState,
  type ScanStatus,
} from './scan.ts';

type Origin = ScanState['origin'];
const ORIGINS: Origin[] = ['upload', 'editor', 'template'];

const REFUSAL: Record<Exclude<ScanStatus, 'clean'>, ScanRefusal> = {
  pending: 'scan-pending',
  infected: 'file-infected',
  unscannable: 'file-unscannable',
};

/**
 * statut, raison, libéré, usage, permis au déposant, permis à un autre utilisateur.
 * D-90 : `clean` tout est permis ; `pending` téléchargement par le déposant, ni aperçu ni partage, éditeur
 * seulement selon l'origine (voir plus bas) ; `unscannable/too_large` téléchargement par le déposant ;
 * autre `unscannable` et `infected` rien tant que le contenu n'est pas libéré, puis téléchargement par le
 * déposant seul ; un contenu libéré n'a jamais d'aperçu, d'édition ni de partage.
 */
const TABLE: [ScanStatus, ScanReason | null, boolean, ContentUse, boolean, boolean][] = [
  ['clean', null, false, 'download', true, true],
  ['clean', null, false, 'edit', true, true],
  ['clean', null, false, 'preview', true, true],
  ['clean', null, false, 'share', true, true],
  ['pending', null, false, 'download', true, false],
  ['pending', null, false, 'edit', false, false],
  ['pending', null, false, 'preview', false, false],
  ['pending', null, false, 'share', false, false],
  ['infected', null, false, 'download', false, false],
  ['infected', null, false, 'edit', false, false],
  ['infected', null, false, 'preview', false, false],
  ['infected', null, false, 'share', false, false],
  ['unscannable', 'encrypted', false, 'download', false, false],
  ['unscannable', 'encrypted', false, 'edit', false, false],
  ['unscannable', 'encrypted', false, 'preview', false, false],
  ['unscannable', 'encrypted', false, 'share', false, false],
  ['unscannable', 'bomb', false, 'download', false, false],
  ['unscannable', 'bomb', false, 'edit', false, false],
  ['unscannable', 'bomb', false, 'preview', false, false],
  ['unscannable', 'bomb', false, 'share', false, false],
  ['unscannable', 'limits', false, 'download', false, false],
  ['unscannable', 'limits', false, 'edit', false, false],
  ['unscannable', 'limits', false, 'preview', false, false],
  ['unscannable', 'limits', false, 'share', false, false],
  ['unscannable', 'too_large', false, 'download', true, false],
  ['unscannable', 'too_large', false, 'edit', false, false],
  ['unscannable', 'too_large', false, 'preview', false, false],
  ['unscannable', 'too_large', false, 'share', false, false],
  ['clean', null, true, 'download', true, true],
  ['clean', null, true, 'edit', true, true],
  ['clean', null, true, 'preview', true, true],
  ['clean', null, true, 'share', true, true],
  ['pending', null, true, 'download', true, false],
  ['pending', null, true, 'edit', false, false],
  ['pending', null, true, 'preview', false, false],
  ['pending', null, true, 'share', false, false],
  ['infected', null, true, 'download', true, false],
  ['infected', null, true, 'edit', false, false],
  ['infected', null, true, 'preview', false, false],
  ['infected', null, true, 'share', false, false],
  ['unscannable', 'encrypted', true, 'download', true, false],
  ['unscannable', 'encrypted', true, 'edit', false, false],
  ['unscannable', 'encrypted', true, 'preview', false, false],
  ['unscannable', 'encrypted', true, 'share', false, false],
  ['unscannable', 'bomb', true, 'download', true, false],
  ['unscannable', 'bomb', true, 'edit', false, false],
  ['unscannable', 'bomb', true, 'preview', false, false],
  ['unscannable', 'bomb', true, 'share', false, false],
  ['unscannable', 'limits', true, 'download', true, false],
  ['unscannable', 'limits', true, 'edit', false, false],
  ['unscannable', 'limits', true, 'preview', false, false],
  ['unscannable', 'limits', true, 'share', false, false],
  ['unscannable', 'too_large', true, 'download', true, false],
  ['unscannable', 'too_large', true, 'edit', false, false],
  ['unscannable', 'too_large', true, 'preview', false, false],
  ['unscannable', 'too_large', true, 'share', false, false],
];

const stateOf = (
  status: ScanStatus,
  reason: ScanReason | null,
  released: boolean,
  origin: Origin,
): ScanState => ({
  status,
  reason,
  signature: status === 'infected' ? 'Eicar-Test-Signature' : null,
  released,
  origin,
  readThrough: status === 'clean',
});

const verdict = (status: ScanStatus, allowed: boolean) =>
  allowed ? { ok: true } : { ok: false, refusal: REFUSAL[status as Exclude<ScanStatus, 'clean'>] };

describe('scanAccess : sain, pas encore relu par NewGate (D-122)', () => {
  const unread: ScanState = { ...stateOf('clean', null, false, 'upload'), readThrough: false };
  const uses = ['download', 'archive', 'edit', 'preview', 'compress', 'extract'] as const;
  it('reste ouvert au déposant, et en attente pour les autres', () => {
    for (const use of uses) {
      expect(scanAccess(unread, use, true)).toEqual({ ok: true });
      expect(scanAccess(unread, use, false)).toEqual({ ok: false, refusal: 'scan-pending' });
    }
  });
  it('ne se partage pas, même par le déposant', () => {
    expect(scanAccess(unread, 'share', true)).toEqual({ ok: false, refusal: 'scan-pending' });
  });
});

describe('scanAccess : tableau de D-90, ligne par ligne', () => {
  for (const [status, reason, released, use, depositor, other] of TABLE) {
    for (const origin of ORIGINS) {
      if (status === 'pending' && use === 'edit' && origin !== 'upload') continue;
      for (const [who, isDepositor, allowed] of [
        ['déposant', true, depositor],
        ['autre utilisateur', false, other],
      ] as const) {
        it(`${status}/${reason ?? '-'} libéré=${String(released)} origine=${origin} ${use} ${who}`, () => {
          expect(scanAccess(stateOf(status, reason, released, origin), use, isDepositor)).toEqual(
            // L'origine ne change que l'édition d'un contenu en attente, vérifiée plus bas.
            verdict(status, allowed),
          );
        });
      }
    }
  }
});

describe('scanAccess : édition d’un contenu en attente selon l’origine (D-90)', () => {
  it.each([
    ['upload', false],
    ['editor', true],
    ['template', true],
  ] as const)(
    'pending, origine %s : édition permise = %s, à tout utilisateur',
    (origin, allowed) => {
      for (const depositor of [true, false]) {
        expect(scanAccess(stateOf('pending', null, false, origin), 'edit', depositor)).toEqual(
          verdict('pending', allowed),
        );
      }
    },
  );
});

describe('scanAccess : refus par défaut', () => {
  it('un statut hors liste est refusé, quel que soit l’usage', () => {
    for (const use of [
      'download',
      'archive',
      'edit',
      'preview',
      'share',
      'compress',
      'extract',
    ] as const) {
      const forced = { ...stateOf('clean', null, true, 'editor'), status: 'trusted' as ScanStatus };
      expect(scanAccess(forced, use, true)).toEqual({ ok: false, refusal: 'scan-pending' });
    }
  });
});

describe('scanAccess: archive', () => {
  it('suit le téléchargement, sauf un infecté libéré : il se télécharge seul, après avertissement', () => {
    for (const [status, reason, released, use, depositor, other] of TABLE) {
      if (use !== 'download') continue;
      for (const [mine, allowed] of [
        [true, depositor],
        [false, other],
      ] as const) {
        const state = stateOf(status, reason, released, 'upload');
        expect([status, reason, released, mine, scanAccess(state, 'archive', mine).ok]).toEqual([
          status,
          reason,
          released,
          mine,
          status === 'infected' ? false : allowed,
        ]);
      }
    }
  });
});

describe('scanAccess : ZIP dans Fichiers (D-113, D-114)', () => {
  const states = TABLE.filter(([, , , use]) => use === 'download');

  it('compress : un contenu sain seulement, même libéré ou de son déposant', () => {
    for (const [status, reason, released] of states) {
      for (const mine of [true, false]) {
        expect(scanAccess(stateOf(status, reason, released, 'upload'), 'compress', mine)).toEqual(
          verdict(status, status === 'clean'),
        );
      }
    }
  });

  it('extract : sain, ou trop gros ou chiffré pour l’antivirus, et alors par son déposant seul', () => {
    for (const [status, reason, released] of states) {
      for (const mine of [true, false]) {
        const unread = mine && (reason === 'too_large' || reason === 'encrypted');
        expect(scanAccess(stateOf(status, reason, released, 'upload'), 'extract', mine)).toEqual(
          verdict(status, status === 'clean' || unread),
        );
      }
    }
  });

  it('protected : le ZIP chiffré par NewGate se télécharge sans libération, par son déposant seul', () => {
    for (const mine of [true, false]) {
      const state = stateOf('unscannable', 'encrypted', false, 'protected');
      expect(scanAccess(state, 'download', mine)).toEqual(verdict('unscannable', mine));
      expect(scanAccess(state, 'share', mine)).toEqual(verdict('unscannable', false));
      expect(scanAccess(state, 'preview', mine)).toEqual(verdict('unscannable', false));
    }
  });

  it('protected : toute autre raison, ou une infection, garde sa règle', () => {
    for (const reason of ['bomb', 'limits'] as const) {
      const state = stateOf('unscannable', reason, false, 'protected');
      expect(scanAccess(state, 'download', true).ok).toBe(false);
    }
    expect(scanAccess(stateOf('infected', null, false, 'protected'), 'download', true).ok).toBe(
      false,
    );
  });
});
