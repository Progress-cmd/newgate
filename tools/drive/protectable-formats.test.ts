// Le navigateur ne peut pas importer un module du serveur : les formats qui portent leur propre mot de passe (D-115) et
// la taille maximale sont écrits deux fois. Ce test les garde égaux.
import {
  MAX_DOCUMENT_PASSWORD_BYTES,
  MAX_PROTECTABLE_BYTES,
  PROTECTABLE_EXTENSIONS,
} from '@newgate/module-drive';
import { expect, it } from 'vitest';

it('propose à l’écran exactement ce que le serveur sait protéger', async () => {
  // Chemin dans une variable : TypeScript ne vérifie pas ici les sources du navigateur.
  const path = new URL('../../apps/web/src/apps/drive/protectable.ts', import.meta.url).href;
  const web = (await import(path)) as Record<string, unknown>;
  expect(web.PROTECTABLE_EXTENSIONS).toEqual(PROTECTABLE_EXTENSIONS);
  expect(web.MAX_PROTECTABLE_BYTES).toBe(MAX_PROTECTABLE_BYTES);
  expect(web.MAX_DOCUMENT_PASSWORD_BYTES).toBe(MAX_DOCUMENT_PASSWORD_BYTES);
});
