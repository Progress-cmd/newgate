// Parcours de l'appli Agenda (phase 2.1), sous Europe/Paris et America/New_York, et sur mobile :
// événement simple créé, modifié et supprimé ; journée entière au même jour dans les deux fuseaux ;
// import du .ics Google du corpus (série, exception et occurrence déplacée).
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { ALICE, expect, expectUsableScreen, login, test } from './fixtures.ts';

const GOOGLE_ICS = join(import.meta.dirname, '../../../tools/compat/calendar/google.ics');

/** Case d'un jour en vue mois, par le nom complet de son bouton. */
const dayCell = (page: Page, name: string) =>
  page.getByRole('cell').filter({ has: page.getByRole('button', { name, exact: true }) });

async function openCalendar(page: Page, search: string): Promise<void> {
  await page.goto(`/calendar?${search}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Agenda' })).toBeVisible();
}

test('alice opens the calendar from the launcher, in the right view for her screen', async ({
  page,
}) => {
  await login(page, ALICE);
  await page.getByRole('button', { name: 'Applications' }).click();
  await page.getByRole('link', { name: 'Agenda' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Agenda' })).toBeVisible();
  await expect(page).toHaveTitle('Agenda · NewGate');
  const small = (page.viewportSize()?.width ?? 1000) < 640;
  await expect(
    page.getByRole('button', { name: small ? 'Jour' : 'Mois', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expectUsableScreen(page);
  for (const view of ['Semaine', 'Jour', 'Mois']) {
    await page.getByRole('button', { name: view, exact: true }).click();
    await expect(page.getByRole('button', { name: view, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expectUsableScreen(page);
  }
  // Navigation au clavier seul.
  const period = page.getByRole('heading', { level: 2 });
  const before = await period.textContent();
  await page.getByRole('button', { name: 'Période suivante' }).focus();
  await page.keyboard.press('Enter');
  await expect(period).not.toHaveText(before ?? '');
  await page.getByRole('button', { name: "Aujourd'hui" }).focus();
  await page.keyboard.press('Enter');
  await expect(period).toHaveText(before ?? '');
});

test('alice creates, edits and deletes an appointment on a Tuesday', async ({ page }, info) => {
  const title = `Dentiste ${info.project.name} ${String(Date.now())}`;
  await login(page, ALICE);
  // Mardi 2 février 2027.
  await openCalendar(page, 'view=week&date=2027-02-02');
  await page.getByRole('button', { name: 'Nouvel événement' }).click();
  const form = page.getByRole('dialog', { name: 'Nouvel événement' });
  await form.getByLabel('Titre').fill(title);
  await expect(form.getByRole('group', { name: 'Début' }).getByLabel('Date')).toHaveValue(
    '2027-02-02',
  );
  await form.getByRole('group', { name: 'Début' }).getByLabel('Heure').fill('10:00');
  await form.getByRole('group', { name: 'Fin' }).getByLabel('Heure').fill('11:00');
  await expectUsableScreen(page);
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(form).toBeHidden();

  const chip = page.getByRole('button', { name: new RegExp(title) });
  await expect(chip).toContainText('10:00 – 11:00');
  await chip.click();
  const details = page.getByRole('dialog', { name: title });
  await expect(details).toContainText('mardi 2 février 2027');
  await expectUsableScreen(page);
  await details.getByRole('button', { name: 'Modifier' }).click();
  const edit = page.getByRole('dialog', { name: "Modifier l'événement" });
  await edit.getByRole('group', { name: 'Fin' }).getByLabel('Heure').fill('11:30');
  await edit.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(edit).toBeHidden();
  await expect(chip).toContainText('10:00 – 11:30');

  await chip.click();
  await details.getByRole('button', { name: 'Supprimer' }).click();
  await details.getByRole('button', { name: 'Oui, supprimer' }).click();
  await expect(details).toBeHidden();
  await expect(chip).toHaveCount(0);
});

test('a whole day stays on its date in every time zone', async ({ page }, info) => {
  const title = `Congé ${info.project.name} ${String(Date.now())}`;
  await login(page, ALICE);
  await openCalendar(page, 'view=month&date=2027-01-15');
  await page.getByRole('button', { name: 'Nouvel événement' }).click();
  const form = page.getByRole('dialog', { name: 'Nouvel événement' });
  await form.getByLabel('Titre').fill(title);
  await form.getByRole('checkbox', { name: 'Journée entière' }).check();
  await form.getByRole('group', { name: 'Début' }).getByLabel('Date').fill('2027-01-15');
  await form.getByRole('group', { name: 'Fin' }).getByLabel('Date').fill('2027-01-15');
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(form).toBeHidden();

  const chip = page.getByRole('button', { name: title });
  await expect(
    dayCell(page, 'vendredi 15 janvier 2027').getByRole('button', { name: title }),
  ).toBeVisible();
  await expect(chip).toHaveCount(1);

  await chip.click();
  const details = page.getByRole('dialog', { name: title });
  await details.getByRole('button', { name: 'Supprimer' }).click();
  await details.getByRole('button', { name: 'Oui, supprimer' }).click();
  await expect(chip).toHaveCount(0);
});

test('alice imports the Google export and sees the series, its exception and its moved occurrence', async ({
  page,
}) => {
  await login(page, ALICE);
  await openCalendar(page, 'view=month&date=2027-01-04');
  await page.getByRole('button', { name: 'Importer un fichier .ics' }).click();
  const dialog = page.getByRole('dialog', { name: 'Importer un fichier .ics' });
  await dialog.getByLabel('Fichier .ics').setInputFiles(GOOGLE_ICS);
  await dialog.getByRole('button', { name: 'Importer', exact: true }).click();
  // Un compte partagé entre les navigateurs : le premier import crée, les suivants trouvent.
  await expect(dialog.getByText(/importés?$/)).toBeVisible();
  await expect(dialog.getByText(/refusé/)).toHaveText('0 refusé');
  await expectUsableScreen(page);
  await dialog.getByRole('button', { name: 'Fermer' }).click();

  const meeting = (day: string) =>
    dayCell(page, day).getByRole('button', { name: /Réunion d’équipe/ });
  await expect(meeting('lundi 4 janvier 2027')).toHaveCount(1);
  await expect(meeting('lundi 11 janvier 2027')).toContainText('Réunion d’équipe (décalée)');
  await expect(meeting('lundi 18 janvier 2027')).toHaveCount(0);
  await expect(meeting('lundi 25 janvier 2027')).toHaveCount(1);
  await expectUsableScreen(page);

  // Une série reste en lecture seule.
  await meeting('lundi 4 janvier 2027').click();
  const details = page.getByRole('dialog', { name: 'Réunion d’équipe' });
  await expect(details.getByText(/fait partie d'une série/)).toBeVisible();
  await expect(details.getByRole('button', { name: 'Modifier' })).toHaveCount(0);
});
