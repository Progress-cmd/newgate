export const isFromList = (state: unknown): boolean =>
  (state as { contactFromList?: unknown } | null)?.contactFromList === true;

/** Lettres que la forme décomposée ne ramène pas à celle où le serveur les range. */
const LIGATURES: Partial<Record<string, string>> = {
  Æ: 'A',
  Œ: 'O',
  Ø: 'O',
  Đ: 'D',
  Ł: 'L',
  SS: 'S',
};

/** Lettre sous laquelle un nom est rangé, sans accent ; « # » pour ce qui ne commence pas par une lettre. */
export function letterOf(name: string): string {
  const first = Array.from(name.trim().normalize('NFD'))[0]?.toUpperCase() ?? '';
  const base = LIGATURES[first];
  if (base !== undefined) return base;
  return /\p{L}/u.test(first) ? first : '#';
}
