// Page « Synchronisation » (phase 2.1) : serveur et identifiant DAV, mot de passe d'application
// montré une seule fois, puis révoqué.
import { ALICE, expect, expectUsableScreen, login, test } from './fixtures.ts';

test('alice creates an app password, sees it once, then revokes it', async ({ page }, info) => {
  const label = `Téléphone ${info.project.name} ${String(Date.now())}`;
  await login(page, ALICE);
  await page.getByRole('button', { name: ALICE.name }).click();
  await page.getByRole('menuitem', { name: 'Synchronisation' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Synchronisation' })).toBeVisible();
  await expect(page.getByRole('button', { name: "Copier l'adresse du serveur" })).toBeVisible();
  await expectUsableScreen(page);

  await page.getByLabel("Nom de l'appareil").fill(label);
  await page.getByRole('button', { name: 'Créer un mot de passe' }).click();
  const shown = page.getByRole('region', { name: `Mot de passe pour « ${label} »` });
  const secret = shown.locator('code');
  await expect(secret).toHaveText(/\S{8,}/);
  const value = await secret.textContent();
  await expect(shown.getByRole('button', { name: 'Copier le mot de passe' })).toBeVisible();
  await expectUsableScreen(page);

  // Jamais réaffiché : ni après un rechargement, ni dans la liste.
  await page.reload();
  await expect(page.getByText(label)).toBeVisible();
  // Le secret est affiché par groupes de 4 : on cherche le `code` qui le contient entier.
  expect(value).toMatch(/\S{8,}/);
  await expect(page.locator('code', { hasText: value ?? 'absent' })).toHaveCount(0);

  await page.getByRole('button', { name: `Révoquer ${label}` }).click();
  const dialog = page.getByRole('dialog', { name: `Révoquer « ${label} » ?` });
  await dialog.getByRole('button', { name: 'Révoquer' }).click();
  await expect(page.getByRole('button', { name: `Révoquer ${label}` })).toHaveCount(0);
  await expect(page.getByRole('main').getByText(label)).toHaveCount(0);
});
