// @ts-check
import js from '@eslint/js';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/dist-viewer/**',
      '**/fixtures/**',
      '**/node_modules/**',
      '.superpowers/**',
      '.turbo/**',
      // Scripts jetables de pdf.js (tâche 2 de la 1.7, docs/notes/clamav-pdfjs-1.3.md), hors de `pnpm check` ; à retirer avec la PR E.
      'tools/spikes/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['*.js'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },
  {
    files: ['**/*.tsx'],
    ...jsxA11y.flatConfigs.strict,
  },
  {
    files: ['**/*.tsx', '**/*.ts'],
    ...reactHooks.configs.flat.recommended,
  },
  {
    files: ['**/*.js', '**/*.cjs', '**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    // Script sans dépendance, lancé par `node -e` sur le serveur : hors de tout projet TypeScript.
    files: ['infra/**/*.mjs'],
    languageOptions: { parserOptions: { projectService: false } },
  },
);
