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
});

const verdict = (status: ScanStatus, allowed: boolean) =>
  allowed ? { ok: true } : { ok: false, refusal: REFUSAL[status as Exclude<ScanStatus, 'clean'>] };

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
    for (const use of ['download', 'archive', 'edit', 'preview', 'share'] as const) {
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
