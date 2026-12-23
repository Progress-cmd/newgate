import { describe, expect, it } from 'vitest';
import en from '../locales/en.json';
import fr from '../locales/fr.json';
import { ApiError } from './api.ts';
import { createI18n } from './i18n.ts';
import { problemMessage } from './problems.ts';

describe('problemMessage: analysis status (D-90)', () => {
  const slugs = [
    'file-infected',
    'file-unscannable',
    'scan-pending',
    'not-releasable',
    'preview-unavailable',
  ] as const;

  it.each([
    ['fr', fr],
    ['en', en],
  ] as const)('translates each refusal in %s, never the server text', (language, texts) => {
    const i18n = createI18n({ navigatorLanguages: [language] });
    for (const slug of slugs) {
      const message = problemMessage(i18n.t, new ApiError(409, `/problems/${slug}`));
      expect(message).toBe(texts.problems[slug]);
      expect(message).not.toBe(texts.problems.generic);
    }
  });
});

describe('problemMessage: every translated refusal is reachable', () => {
  it.each([
    ['fr', fr],
    ['en', en],
  ] as const)('shows each text of the %s catalogue', (language, texts) => {
    const i18n = createI18n({ navigatorLanguages: [language] });
    for (const [slug, text] of Object.entries(texts.problems)) {
      expect(problemMessage(i18n.t, new ApiError(409, `/problems/${slug}`))).toBe(text);
    }
  });
});
