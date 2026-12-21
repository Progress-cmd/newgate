import { describe, expect, it } from 'vitest';
import { classify } from './verdict.ts';

describe('classify', () => {
  it('rend clean pour une analyse sans détection', () => {
    expect(classify({ kind: 'ok' })).toEqual({ status: 'clean' });
  });

  it('rend infected avec la signature pour un nom ordinaire', () => {
    expect(classify({ kind: 'found', signature: 'NewGate.Test.EICAR' })).toEqual({
      status: 'infected',
      signature: 'NewGate.Test.EICAR',
    });
    expect(classify({ kind: 'found', signature: 'Win.Test.EICAR_HDB-1' })).toEqual({
      status: 'infected',
      signature: 'Win.Test.EICAR_HDB-1',
    });
  });

  it.each([
    ['Heuristics.Encrypted.Zip', 'encrypted'],
    ['Heuristics.Encrypted.7Zip', 'encrypted'],
    ['Heuristics.Encrypted.RAR', 'encrypted'],
    ['Heuristics.Encrypted.PDF', 'encrypted'],
    ['Heuristics.Zip.OverlappingFiles', 'bomb'],
    ['Heuristics.Limits.Exceeded.MaxRecursion', 'bomb'],
    ['Heuristics.Limits.Exceeded.MaxFiles', 'bomb'],
    ['Heuristics.Limits.Exceeded.MaxScanSize', 'bomb'],
    ['Heuristics.Limits.Exceeded.MaxScanTime', 'limits'],
    ['Heuristics.Limits.Exceeded.MaxFileSize', 'limits'],
    ['Heuristics.Limits.Exceeded.EmailHeaderBytes', 'limits'],
    ['Heuristics.Limits.Exceeded.EmailHeaders', 'limits'],
    ['Heuristics.Limits.Exceeded.EmailLineFoldCnt', 'limits'],
    ['Heuristics.Limits.Exceeded.EmailMIMEArguments', 'limits'],
    ['Heuristics.Limits.Exceeded.EmailMIMEPartsPerMessage', 'limits'],
  ] as const)('classe %s en unscannable/%s, avec la signature', (signature, reason) => {
    expect(classify({ kind: 'found', signature })).toEqual({
      status: 'unscannable',
      reason,
      signature,
    });
  });

  it.each([
    'Heuristics.Unknown.Thing',
    'Heuristics.Encrypted.Unknown',
    'Heuristics.Limits.Exceeded.Other',
    'Heuristics.OLE2.ContainsMacros.VBA',
    'Heuristics.',
    'Heuristics.Encrypted.Zip.Extra',
    'heuristics.encrypted.zip',
  ])('un nom heuristique inconnu (%s) vaut infected', (signature) => {
    expect(classify({ kind: 'found', signature })).toEqual({ status: 'infected', signature });
  });

  it('ne classe jamais en heuristique une signature qui la contient seulement en son milieu', () => {
    expect(classify({ kind: 'found', signature: 'Win.Heuristics.Encrypted.Zip' })).toMatchObject({
      status: 'infected',
    });
  });
});
