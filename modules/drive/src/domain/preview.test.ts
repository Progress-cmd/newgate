import { describe, expect, it } from 'vitest';
import { PREVIEW_LIMITS, previewKind } from './preview.ts';
import type { ScanState } from './scan.ts';

const clean: ScanState = {
  status: 'clean',
  reason: null,
  signature: null,
  released: false,
  origin: 'upload',
  readThrough: true,
};

const blob = (
  mediaType: string | null,
  over: { scan?: ScanState; pixels?: number | null; sizeBytes?: number } = {},
) => ({
  scan: clean,
  mediaType,
  pixels: mediaType === 'application/pdf' ? null : 1,
  sizeBytes: 1,
  ...over,
});

const IMAGES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'];

describe('previewKind', () => {
  it('holds the limits of D-94', () => {
    expect(PREVIEW_LIMITS).toEqual({
      imageBytes: 50 * 2 ** 20,
      imagePixels: 100_000_000,
      pdfBytes: 200 * 2 ** 20,
      textBytes: 2 * 2 ** 20,
    });
  });

  it.each(IMAGES)('shows %s up to the byte and pixel limits, not one unit beyond', (type) => {
    const { imageBytes, imagePixels } = PREVIEW_LIMITS;
    expect(previewKind(blob(type, { sizeBytes: imageBytes, pixels: imagePixels }))).toBe('image');
    expect(previewKind(blob(type, { sizeBytes: imageBytes + 1 }))).toBe('too-large');
    expect(previewKind(blob(type, { pixels: imagePixels + 1 }))).toBe('too-large');
  });

  it('shows a PDF up to its limit, not one byte beyond', () => {
    const { pdfBytes } = PREVIEW_LIMITS;
    expect(previewKind(blob('application/pdf', { sizeBytes: pdfBytes }))).toBe('pdf');
    expect(previewKind(blob('application/pdf', { sizeBytes: pdfBytes + 1 }))).toBe('too-large');
  });

  it('shows a text up to its limit, not one byte beyond (D-127)', () => {
    const { textBytes } = PREVIEW_LIMITS;
    expect(previewKind(blob('text/plain', { sizeBytes: textBytes, pixels: null }))).toBe('text');
    expect(previewKind(blob('text/plain', { sizeBytes: textBytes + 1 }))).toBe('too-large');
  });

  it('never previews an image of unknown dimensions', () => {
    expect(previewKind(blob('image/jpeg', { pixels: null }))).toBe('format');
  });

  it.each([null, 'image/svg+xml', 'image/heic', 'image/tiff', 'text/html', ''])(
    'refuses the type %s',
    (type) => {
      expect(previewKind(blob(type))).toBe('format');
    },
  );

  // Le statut seul décide, même quand le type reconnu est toujours là.
  it('refuses an infected PDF whose type is still known', () => {
    const scan: ScanState = { ...clean, status: 'infected' };
    expect(previewKind(blob('application/pdf', { scan }))).toBe('file-infected');
  });

  it.each([
    ['pending', null, false, 'scan-pending'],
    ['infected', null, false, 'file-infected'],
    ['infected', null, true, 'file-infected'],
    ['unscannable', 'encrypted', false, 'file-unscannable'],
    ['unscannable', 'encrypted', true, 'file-unscannable'],
    ['unscannable', 'too_large', false, 'file-unscannable'],
  ] as const)('refuses a %s content (%s, released: %s)', (status, reason, released, refusal) => {
    const scan: ScanState = { ...clean, status, reason, released };
    expect(previewKind(blob('image/png', { scan }))).toBe(refusal);
    expect(previewKind(blob('application/pdf', { scan }))).toBe(refusal);
  });
});
