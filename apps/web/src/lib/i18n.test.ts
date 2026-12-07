import { describe, expect, it } from 'vitest';
import en from '../locales/en.json';
import fr from '../locales/fr.json';
import { createI18n, LANGUAGE_STORAGE_KEY } from './i18n.ts';

/** Clés « a.b.c » de toutes les feuilles d'un objet de traductions. */
function keys(tree: unknown, prefix = ''): string[] {
  if (typeof tree !== 'object' || tree === null) return [prefix];
  return Object.entries(tree).flatMap(([k, v]) => keys(v, prefix === '' ? k : `${prefix}.${k}`));
}

function leaves(tree: unknown): unknown[] {
  if (typeof tree !== 'object' || tree === null) return [tree];
  return Object.values(tree).flatMap(leaves);
}

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear: () => {
      data.clear();
    },
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => {
      data.delete(k);
    },
    setItem: (k, v) => {
      data.set(k, v);
    },
  };
}

describe('i18n', () => {
  it('fr and en have the same keys', () => {
    expect(keys(en).sort()).toEqual(keys(fr).sort());
  });

  it('has no empty translation', () => {
    for (const value of [...leaves(fr), ...leaves(en)]) {
      expect(typeof value).toBe('string');
      expect(String(value).trim()).not.toBe('');
    }
  });

  it('keeps the product name in a single key', () => {
    expect(fr.product.name).toBe(en.product.name);
  });

  it('falls back to fr', () => {
    const i18n = createI18n({ storage: memoryStorage(), navigatorLanguages: ['de-DE', 'es'] });
    expect(i18n.language).toBe('fr');
  });

  it('picks en from the browser languages', () => {
    const i18n = createI18n({ storage: memoryStorage(), navigatorLanguages: ['en-GB', 'fr'] });
    expect(i18n.language).toBe('en');
  });

  it('prefers the stored language and ignores an unknown one', () => {
    const stored = createI18n({
      storage: memoryStorage({ [LANGUAGE_STORAGE_KEY]: 'en' }),
      navigatorLanguages: ['fr-FR'],
    });
    expect(stored.language).toBe('en');
    const unknown = createI18n({
      storage: memoryStorage({ [LANGUAGE_STORAGE_KEY]: 'xx' }),
      navigatorLanguages: ['fr-FR'],
    });
    expect(unknown.language).toBe('fr');
  });

  it('does not store a language the user did not choose', () => {
    const storage = memoryStorage();
    createI18n({ storage, navigatorLanguages: ['en-US'] });
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();
    expect(document.documentElement.lang).toBe('en');
  });

  it('survives a storage that throws (site data blocked, quota)', async () => {
    const throwing = memoryStorage();
    throwing.getItem = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    throwing.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
    const i18n = createI18n({ storage: throwing, navigatorLanguages: ['fr'] });
    expect(i18n.language).toBe('fr');
    await i18n.changeLanguage('en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('does not throw when localStorage itself is blocked', () => {
    const original = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('blocked', 'SecurityError');
      },
    });
    try {
      expect(createI18n({ navigatorLanguages: ['en'] }).language).toBe('en');
    } finally {
      if (original !== undefined) Object.defineProperty(window, 'localStorage', original);
    }
  });

  it('translates synchronously after creation', () => {
    const i18n = createI18n({ storage: memoryStorage(), navigatorLanguages: ['fr'] });
    expect(i18n.t('product.name')).toBe(fr.product.name);
    expect(i18n.t('app.loading')).toBe(fr.app.loading);
  });

  it('changing language updates html lang and the stored preference', async () => {
    const storage = memoryStorage();
    const i18n = createI18n({ storage, navigatorLanguages: ['fr'] });
    expect(document.documentElement.lang).toBe('fr');
    await i18n.changeLanguage('en');
    expect(document.documentElement.lang).toBe('en');
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBe('en');
    expect(i18n.t('app.loading')).toBe(en.app.loading);
  });
});
