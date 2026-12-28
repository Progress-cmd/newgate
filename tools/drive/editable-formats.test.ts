// Le navigateur ne peut pas importer un module du serveur : la liste des formats que l'éditeur ouvre et la taille
// maximale sont écrites deux fois. Ce test les garde égales.
import { EDITABLE_FORMATS, MAX_EDITABLE_BYTES, MAX_TEXT_BYTES } from '@newgate/module-drive';
import { expect, it } from 'vitest';

it('propose à l’écran exactement ce que le serveur sait ouvrir', async () => {
  // Chemin dans une variable : TypeScript ne vérifie pas ici les sources du navigateur.
  const path = new URL('../../apps/web/src/apps/drive/editable.ts', import.meta.url).href;
  const web = (await import(path)) as {
    EDITABLE_EXTENSIONS: readonly string[];
    MAX_EDITABLE_BYTES: number;
    MAX_TEXT_BYTES: number;
  };
  expect([...web.EDITABLE_EXTENSIONS].sort()).toEqual([...EDITABLE_FORMATS.keys()].sort());
  expect(web.MAX_EDITABLE_BYTES).toBe(MAX_EDITABLE_BYTES);
  expect(web.MAX_TEXT_BYTES).toBe(MAX_TEXT_BYTES);
});
