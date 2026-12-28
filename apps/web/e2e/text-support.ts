// Ce que les parcours de l'éditeur de texte ont en commun.
import type { Page } from '@playwright/test';
import { ALICE, expect, login, newItem } from './fixtures.ts';

export const heading = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true });
export const field = (page: Page, name: string) =>
  page.getByRole('textbox', { name: `Texte de ${name}` });
export const state = (page: Page) => page.locator('[data-text-state]');

export async function create(page: Page, kind: string, title: string, name: string): Promise<void> {
  await newItem(page, kind);
  const dialog = page.getByRole('dialog', { name: title });
  await dialog.getByRole('textbox', { name: 'Nom' }).fill(name);
  await dialog.getByRole('textbox', { name: 'Nom' }).press('Enter');
}

export async function openFolder(page: Page, name: string): Promise<void> {
  await login(page, ALICE);
  await page.goto('/drive');
  await expect(heading(page, 'Mes fichiers')).toBeVisible();
  await create(page, 'Dossier', 'Nouveau dossier', name);
  await page.getByRole('link', { name, exact: true }).click();
  await expect(heading(page, name)).toBeVisible();
}

export async function rowAction(page: Page, name: string, action: string): Promise<void> {
  await page.getByRole('button', { name: `Actions pour ${name}`, exact: true }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

/** Les comptes de démonstration sont partagés : rien ne reste. */
export async function trash(page: Page, folder: string): Promise<void> {
  await page.goto('/drive');
  await rowAction(page, folder, 'Mettre à la corbeille');
  await expect(page.getByRole('link', { name: folder, exact: true })).toBeHidden();
}
