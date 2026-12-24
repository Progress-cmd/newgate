// L'éditeur de texte mis en forme (D-107), chargé avec l'écran qui écrit, et ses libellés.
import type { RichTextLabels } from '@newgate/ui/rich-text';
import type { TFunction } from 'i18next';

export const loadEditor = async () => (await import('@newgate/ui/rich-text')).RichText;
export type Editor = Awaited<ReturnType<typeof loadEditor>>;

const LABELS = [
  ...(['toolbar', 'bold', 'italic', 'underline', 'strike', 'bulletList', 'orderedList'] as const),
  ...(['quote', 'link', 'clear', 'linkAddress', 'linkInvalid', 'linkApply', 'linkRemove'] as const),
  'cancel',
] as const satisfies readonly (keyof RichTextLabels)[];

export const editorLabels = (t: TFunction) =>
  Object.fromEntries(
    LABELS.map((name) => [name, t(`mail.editor.${name}`)]),
  ) as unknown as RichTextLabels;
