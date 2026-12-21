// Oracle de D-90 : le tableau des règles d'accès, écrit à plat et indépendamment de l'implémentation.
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
const USES: ContentUse[] = ['download', 'edit', 'preview', 'share'];
const ORIGINS: Origin[] = ['upload', 'editor', 'template'];
const REASONS: ScanReason[] = ['encrypted', 'bomb', 'limits', 'too_large'];

/** États valides (contraintes de la base) : un statut, et une raison seulement pour `unscannable`. */
const STATES: { status: ScanStatus; reason: ScanReason | null; signature: string | null }[] = [
  { status: 'pending', reason: null, signature: null },
  { status: 'clean', reason: null, signature: null },
  { status: 'infected', reason: null, signature: 'Eicar-Test-Signature' },
  ...REASONS.map((reason) => ({
    status: 'unscannable' as const,
    reason,
    signature: reason === 'too_large' ? null : `Heuristics.${reason}`,
  })),
];

const REFUSAL: Record<ScanStatus, ScanRefusal> = {
  pending: 'scan-pending',
  clean: 'scan-pending', // jamais utilisé : `clean` n'est jamais refusé
  infected: 'file-infected',
  unscannable: 'file-unscannable',
};

/** Usages permis, par classe d'état. `owner` : le déposant seul. */
function allowed(s: ScanState, use: ContentUse, depositor: boolean): boolean {
  switch (s.status) {
    case 'clean':
      return true;
    case 'pending':
      // Téléchargement par le déposant ; édition seulement si l'éditeur ou un modèle l'a écrit ; rien d'autre.
      if (use === 'download') return depositor;
      if (use === 'edit') return s.origin === 'editor' || s.origin === 'template';
      return false;
    case 'unscannable':
      // Trop gros : téléchargement par le déposant, sans libération. Autres raisons : libération d'abord.
      if (use !== 'download') return false;
      if (s.reason === 'too_large') return depositor;
      return s.released && depositor;
    case 'infected':
      // Libéré par l'administrateur : téléchargement par le déposant seul.
      return use === 'download' && s.released && depositor;
  }
}

describe('scanAccess : tableau de D-90, case par case', () => {
  for (const state of STATES) {
    for (const released of [false, true]) {
      for (const origin of ORIGINS) {
        for (const use of USES) {
          for (const depositor of [true, false]) {
            const scan: ScanState = { ...state, released, origin };
            const name = `${state.status}/${state.reason ?? '-'} libéré=${String(released)} origine=${origin} ${use} déposant=${String(depositor)}`;
            it(name, () => {
              const result = scanAccess(scan, use, depositor);
              if (allowed(scan, use, depositor)) {
                expect(result).toEqual({ ok: true });
              } else {
                expect(result).toEqual({ ok: false, refusal: REFUSAL[state.status] });
              }
            });
          }
        }
      }
    }
  }
});

describe('scanAccess : propriétés', () => {
  it('un contenu libéré, infecté ou non, n’a jamais d’aperçu, d’édition ni de partage', () => {
    for (const state of STATES.filter(
      (s) => s.status === 'infected' || s.status === 'unscannable',
    )) {
      for (const origin of ORIGINS) {
        for (const use of ['preview', 'edit', 'share'] as const) {
          for (const depositor of [true, false]) {
            const r = scanAccess({ ...state, released: true, origin }, use, depositor);
            expect(r.ok).toBe(false);
          }
        }
      }
    }
  });

  it('un contenu infecté ne sort que libéré, et par son déposant', () => {
    const infected = {
      status: 'infected',
      reason: null,
      signature: 'X',
      origin: 'upload',
    } as const;
    expect(scanAccess({ ...infected, released: false }, 'download', true).ok).toBe(false);
    expect(scanAccess({ ...infected, released: true }, 'download', false).ok).toBe(false);
    expect(scanAccess({ ...infected, released: true }, 'download', true).ok).toBe(true);
  });

  it('la libération ne change rien à un contenu sain ou en attente', () => {
    for (const status of ['clean', 'pending'] as const) {
      const base = { status, reason: null, signature: null, origin: 'upload' as const };
      for (const use of USES) {
        expect(scanAccess({ ...base, released: true }, use, true)).toEqual(
          scanAccess({ ...base, released: false }, use, true),
        );
      }
    }
  });
});
