export const isFromList = (state: unknown): boolean =>
  (state as { contactFromList?: unknown } | null)?.contactFromList === true;

/** Lettre sous laquelle un nom est rangé, sans accent ; « # » pour ce qui ne commence pas par une lettre. */
export function letterOf(name: string): string {
  const first = Array.from(name.trim().normalize('NFD'))[0]?.toUpperCase() ?? '';
  return /\p{L}/u.test(first) ? first : '#';
}
