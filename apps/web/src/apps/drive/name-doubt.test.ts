import { describe, expect, it } from 'vitest';
import { nameDoubt } from './name-doubt.ts';

describe('noms trompeurs (D-125)', () => {
  it.each([
    ['fac\u200bture.pdf', 'hidden'],
    ['\ufefffacture.pdf', 'hidden'],
    ['fac\u00adture.pdf', 'hidden'],
    ['facture\u3164.pdf', 'hidden'],
    ['facture\u2800\u2800.exe', 'hidden'],
    ['fac\u200dture.pdf', 'hidden'],
    ['\u200cfacture.pdf', 'hidden'],
    ['facture\u200f.pdf', 'hidden'],
    ['facture\u{e0041}.pdf', 'hidden'],
    ['a\ufe0fb.pdf', 'hidden'],
    ['f\u0430cture.pdf', 'scripts'], // « а » cyrillique
    ['f\u03bfto.png', 'scripts'], // « ο » grec
    ['fact\u0578re.pdf', 'scripts'], // « ո » arménien
    ['rapport.pdf          .exe', 'spaces'],
    ['rapport.pdf\u00a0\u2003 .exe', 'spaces'],
  ])('%j : %s', (name, doubt) => {
    expect(nameDoubt(name)).toBe(doubt);
  });

  it.each([
    'Été à Noël – œuvre n°1 (copie) « finale ».docx',
    'Budget 2026  v2.xlsx',
    'Расчёт.xlsx',
    'Отчёт final 2026.pdf',
    'Ελλάδα photos.zip',
    'ΔT et λmax.csv',
    '5 µm.png',
    '東京タワー.jpg',
    '한글 report.hwp',
    'תמונה\u200f 2.png',
    'می\u200cخواهم.txt',
    '۱۰\u200cساله.txt',
    'क्\u200dष.txt',
    'famille 👨\u200d👩\u200d👧 ❤\ufe0f.png',
    'drapeau 🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}.png',
    '1\ufe0f\u20e3 premier.txt',
    '',
  ])('%j n’a rien de trompeur', (name) => {
    expect(nameDoubt(name)).toBeNull();
  });
});
