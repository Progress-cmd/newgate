// Morceaux des parcours en CI : chacun a sa machine et sa pile, et ils tournent en même temps. Dans une pile, un
// seul navigateur à la fois (comptes de démonstration partagés). `E2E_PART` choisit le morceau ; sans elle, sur un
// poste, tout tourne. Répartis pour durer à peu près autant : à revoir quand un morceau dépasse les autres.

export type Parts = Readonly<Record<string, readonly string[]>>;

export const E2E_PARTS = {
  chromium: ['chromium', 'paris', 'new-york', 'mobile-chrome'],
  firefox: ['firefox', 'reflow-320'],
  webkit: ['webkit'],
  iphone: ['mobile-safari'],
  'phone-viewer': ['mobile-chrome-viewer', 'reflow-320-viewer'],
} as const satisfies Parts;

export const OFFICE_PARTS = {
  saves: ['office-chromium', 'office-firefox', 'office-webkit', 'office-android', 'office-iphone'],
  coverage: ['office-chromium-coverage'],
} as const satisfies Parts;

/** Les projets du morceau. Un projet doit appartenir à un morceau et un seul : oublié, il ne tournerait plus en CI. */
export function projectsOf<P extends { name: string }>(
  projects: readonly P[],
  parts: Parts,
  part: string | undefined,
): P[] {
  for (const { name } of projects) {
    const count = Object.values(parts).filter((names) => names.includes(name)).length;
    if (count !== 1)
      throw new Error(`projet « ${name} » dans ${String(count)} morceaux, attendu 1`);
  }
  if (part === undefined || part === '') return [...projects];
  const names = Object.hasOwn(parts, part) ? parts[part] : undefined;
  if (names === undefined) throw new Error(`morceau « ${part} » inconnu`);
  const kept = projects.filter(({ name }) => names.includes(name));
  if (kept.length === 0) throw new Error(`morceau « ${part} » sans projet`);
  return kept;
}
