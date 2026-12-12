import type { LicensePolicy } from './evaluate.ts';

/** Licences compatibles avec l'AGPL-3.0 et acceptées (D-18). Tout le reste est refusé. */
export const policy: LicensePolicy = {
  allowed: [
    'MIT',
    'MIT-0',
    'ISC',
    'BSD-2-Clause',
    'BSD-3-Clause',
    '0BSD',
    'Apache-2.0',
    'MPL-2.0',
    'LGPL-2.1-only',
    'LGPL-2.1-or-later',
    'LGPL-3.0-only',
    'LGPL-3.0-or-later',
    'GPL-3.0-only',
    'GPL-3.0-or-later',
    'AGPL-3.0-only',
    'AGPL-3.0-or-later',
    'CC0-1.0',
    'CC-BY-4.0',
    'Unlicense',
    'BlueOak-1.0.0',
    'Python-2.0',
    'Zlib',
  ],
  exceptions: [
    {
      name: 'spdx-exceptions',
      license: 'CC-BY-3.0',
      justification:
        "Liste de données SPDX utilisée uniquement par l'outil de contrôle des licences (dev), jamais distribuée avec NewGate.",
    },
  ],
};
