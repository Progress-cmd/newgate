/** Champs où les touches écrivent : une case à cocher n'en est pas un. */
const TEXT =
  'textarea, select, [contenteditable=""], [contenteditable="true"], input:not([type="checkbox"], [type="radio"], [type="button"])';

/** On écrit dans un champ, ou un dialogue est ouvert : la page ne prend pas le focus d'elle-même. */
export const isWriting = (): boolean =>
  document.activeElement?.matches(`:is(${TEXT}), dialog[open] *`) === true;

/** Le clavier est pris ailleurs : un champ, un dialogue ou un menu ouvert. Un raccourci de page s'efface. */
export function isTyping(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) return true;
  if (event.target instanceof Element && event.target.closest(TEXT) !== null) return true;
  return document.querySelector('dialog[open], [role="menu"], [data-drawer="open"]') !== null;
}
