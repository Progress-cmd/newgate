// Éditeur d'un Markdown (D-129) contre la vraie pile de dev : les boutons, et le résultat dans le cadre de l'origine de
// contenu, qui n'a que ce que l'appli lui envoie. Sur téléphone, dans les projets de la visionneuse
// (playwright.config.ts).
import { expect, expectUsableScreen, test } from './fixtures.ts';
import { create, field, openFolder, state, trash } from './text-support.ts';

test('a Markdown is written with the buttons, its result beside it or one tab away', async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  const folder = `e2e markdown ${info.project.name} ${String(Date.now())}`;
  await openFolder(page, folder);
  await create(page, 'Markdown', 'Nouveau fichier Markdown', 'courses');
  const text = field(page, 'courses.md');
  await expect(state(page)).toHaveText('Enregistré');
  const preview = page.frameLocator('iframe[title="Aperçu de courses.md"]');
  const tabs = page.getByRole('tablist', { name: 'Affichage' });
  const narrow = (page.viewportSize()?.width ?? 0) < 768;
  await expect(tabs).toBeVisible({ visible: narrow });
  const look = async (name: 'Écrire' | 'Aperçu') => {
    if (narrow) await tabs.getByRole('tab', { name }).click();
  };
  const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
  // Sur Android, CodeMirror attend un instant avant d'appliquer Entrée : un doigt n'est pas si rapide qu'un robot.
  const enter = async (lines: number) => {
    await page.keyboard.press('Enter');
    await expect(text.locator('.cm-line')).toHaveCount(lines);
  };

  await text.click();
  await page.keyboard.type('Courses', { delay: 30 });
  await press('Titre');
  await enter(2);
  await page.keyboard.type('du pain', { delay: 30 });
  await press('Case à cocher');
  // Entrée continue la liste.
  await enter(3);
  await page.keyboard.type('<img src=x> et du ', { delay: 30 });
  await press('Gras');
  await page.keyboard.type('sel', { delay: 30 });
  await expect(text).toContainText('- [ ] <img src=x> et du **sel**');
  await expectUsableScreen(page);

  await look('Aperçu');
  await expect(preview.getByRole('heading', { name: 'Courses' })).toBeVisible();
  await expect(preview.getByRole('checkbox')).toHaveCount(2);
  await expect(preview.locator('strong')).toHaveText('sel');
  await expect(preview.locator('#formatted')).toContainText('<img src=x>');
  await expect(preview.locator('#formatted img')).toHaveCount(0);
  await expectUsableScreen(page);

  await look('Écrire');
  await text.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' et du poivre', { delay: 30 });
  await look('Aperçu');
  await expect(preview.locator('#formatted')).toContainText('et du poivre');
  await expect(state(page)).toHaveText('Enregistré', { timeout: 15_000 });
  await trash(page, folder);
});
