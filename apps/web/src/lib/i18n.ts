// Traductions de l'interface (i18next). Français par défaut, anglais complet ; aucun texte visible en dur.
import i18next, { type i18n } from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../locales/en.json';
import fr from '../locales/fr.json';

export const LANGUAGES = ['fr', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];
export const DEFAULT_LANGUAGE: Language = 'fr';

/** Préférence de langue mémorisée dans le navigateur (valeur non sensible). */
export const LANGUAGE_STORAGE_KEY = 'newgate.lang';

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value);
}

export interface I18nOptions {
  /** Langue imposée (sinon : préférence mémorisée, puis langues du navigateur, puis français). */
  language?: Language;
  storage?: Storage;
  navigatorLanguages?: readonly string[];
}

function initialLanguage(options: I18nOptions, storage: Storage | undefined): Language {
  if (options.language !== undefined) return options.language;
  const stored = storage?.getItem(LANGUAGE_STORAGE_KEY);
  if (isLanguage(stored)) return stored;
  const browser = options.navigatorLanguages ?? globalThis.navigator.languages;
  for (const tag of browser) {
    const primary = tag.toLowerCase().split('-')[0];
    if (isLanguage(primary)) return primary;
  }
  return DEFAULT_LANGUAGE;
}

export function createI18n(options: I18nOptions = {}): i18n {
  const storage = options.storage ?? globalThis.localStorage;
  const instance = i18next.createInstance();
  instance.on('languageChanged', (language) => {
    if (isLanguage(language)) document.documentElement.lang = language;
  });
  void instance.use(initReactI18next).init({
    lng: initialLanguage(options, storage),
    fallbackLng: DEFAULT_LANGUAGE,
    supportedLngs: [...LANGUAGES],
    resources: { fr: { translation: fr }, en: { translation: en } },
    initAsync: false,
    interpolation: { escapeValue: false }, // React échappe déjà.
    returnNull: false,
  });
  // Après l'initialisation : seul un choix explicite est mémorisé, pas la langue du navigateur.
  instance.on('languageChanged', (language) => {
    if (isLanguage(language)) storage.setItem(LANGUAGE_STORAGE_KEY, language);
  });
  return instance;
}
