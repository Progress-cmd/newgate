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
    'Heuristics.Limits.Exceeded',
    'Heuristics.Encrypted',
    'Heuristics.Limit.Exceeded.MaxFiles',
    'heuristics.limits.exceeded.maxfiles',
    ' Heuristics.Limits.Exceeded.Other',
    '__proto__',
    'constructor',
    'Heuristics.OLE2.ContainsMacros.VBA',
    'Heuristics.',
    'heuristics.encrypted.zip',
  ])('un nom heuristique inconnu (%s) vaut infected', (signature) => {
    expect(classify({ kind: 'found', signature })).toEqual({ status: 'infected', signature });
  });

  // Noms `Heuristics.Limits.Exceeded.*` et `Heuristics.Encrypted.*` de libclamav 1.4.7 (commande de régénération
  // dans verdict.ts), y compris ceux que la tâche 2 n'a pas observés.
  it.each([
    'EmailHeaderBytes',
    'EmailHeaders',
    'EmailLineFoldCnt',
    'EmailMIMEArguments',
    'EmailMIMEPartsPerMessage',
    'MaxFileSize',
    'MaxScanTime',
  ])('Heuristics.Limits.Exceeded.%s : unscannable/limits', (name) => {
    const signature = `Heuristics.Limits.Exceeded.${name}`;
    expect(classify({ kind: 'found', signature })).toEqual({
      status: 'unscannable',
      reason: 'limits',
      signature,
    });
  });
  it('un nom Limits.Exceeded inconnu de la liste vaut limits, un nom Encrypted inconnu vaut encrypted', () => {
    expect(
      classify({ kind: 'found', signature: 'Heuristics.Limits.Exceeded.Futur' }),
    ).toMatchObject({
      reason: 'limits',
    });
    for (const name of ['EGG', 'Unknown', 'Zip.Extra']) {
      expect(classify({ kind: 'found', signature: `Heuristics.Encrypted.${name}` })).toMatchObject({
        status: 'unscannable',
        reason: 'encrypted',
      });
    }
  });

  it('ne classe jamais en heuristique une signature qui la contient seulement en son milieu', () => {
    expect(classify({ kind: 'found', signature: 'Win.Heuristics.Encrypted.Zip' })).toMatchObject({
      status: 'infected',
    });
  });
});
