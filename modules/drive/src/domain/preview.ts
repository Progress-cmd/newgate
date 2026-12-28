// Ce qui s'aperçoit dans la visionneuse (D-94) : liste fermée, limites de taille et de pixels. Pur : sans I/O.
import type { MediaType } from './media.ts';
import { scanAccess, type ScanRefusal, type ScanState } from './scan.ts';

export const PREVIEW_LIMITS = {
  imageBytes: 52_428_800,
  imagePixels: 100_000_000,
  pdfBytes: 209_715_200,
  textBytes: 2_097_152,
} as const;

export type PreviewKind = 'image' | 'pdf' | 'text';
export type PreviewRefusal = 'format' | 'too-large' | ScanRefusal;

const IMAGE_TYPES: ReadonlySet<string> = new Set<MediaType>([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
]);

export const isPreviewKind = (kind: PreviewKind | PreviewRefusal): kind is PreviewKind =>
  kind === 'image' || kind === 'pdf' || kind === 'text';

/** D'après le statut, le type reconnu, la taille et les pixels. */
export function previewKind(blob: {
  scan: ScanState;
  mediaType: string | null;
  pixels: number | null;
  sizeBytes: number;
}): PreviewKind | PreviewRefusal {
  // La règle d'accès unique (D-90) : seul un contenu sain a un aperçu. Pour un autre que le déposant, l'appelant vérifie
  // en plus qu'il a été relu (D-122).
  const access = scanAccess(blob.scan, 'preview', true);
  if (!access.ok) return access.refusal;
  const { mediaType, pixels, sizeBytes } = blob;
  if (mediaType === 'application/pdf') {
    return sizeBytes > PREVIEW_LIMITS.pdfBytes ? 'too-large' : 'pdf';
  }
  if (mediaType === 'text/plain') {
    return sizeBytes > PREVIEW_LIMITS.textBytes ? 'too-large' : 'text';
  }
  if (mediaType === null || !IMAGE_TYPES.has(mediaType)) return 'format';
  if (sizeBytes > PREVIEW_LIMITS.imageBytes) return 'too-large';
  // Dimensions inconnues : pas d'aperçu, jamais d'estimation.
  if (pixels === null) return 'format';
  return pixels > PREVIEW_LIMITS.imagePixels ? 'too-large' : 'image';
}
