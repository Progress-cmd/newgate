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
    ['facture\u{e0100}.pdf', 'hidden'],
    ['facture.\ufe01pdf', 'hidden'],
    ['facture\u061c.pdf', 'hidden'],
    ['fac\u180bture.pdf', 'hidden'],
    ['F\u0410CTURE.pdf', 'scripts'], // « А » cyrillique
    ['factur\u0435.pdf', 'scripts'], // « е » cyrillique, en fin de mot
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
    'νmax, χT et ρCp.csv',
    'PDFки, SMSка и WhatsAppта.txt',
    'VКонтакте.png',
    'گزارش PDF\u200cها.docx',
    '2\u200cساله.pdf',
    'تقرير \u061c2026.pdf',
    'ᠮᠣᠩᠭᠣᠯ\u180b.txt',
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
