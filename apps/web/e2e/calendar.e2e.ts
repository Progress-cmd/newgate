// Parcours de l'appli Agenda (phase 2.1), sous Europe/Paris et America/New_York, et sur mobile :
// événement simple créé, modifié et supprimé ; journée entière au même jour dans les deux fuseaux ;
// import du .ics Google du corpus (série, exception et occurrence déplacée).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { ALICE, expect, expectUsableScreen, login, openApp, test } from './fixtures.ts';

const GOOGLE_ICS = join(import.meta.dirname, '../../../tools/compat/calendar/google.ics');

/** Case d'un jour en vue mois, par le nom complet de son bouton. */
const dayCell = (page: Page, name: string) =>
  page
    .getByRole('main')
    .getByRole('cell')
    .filter({ has: page.getByRole('button', { name, exact: true }) });

async function openCalendar(page: Page, search: string): Promise<void> {
  await page.goto(`/calendar?${search}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Agenda' })).toBeVisible();
}

test('alice opens the calendar from the launcher, in the right view for her screen', async ({
  page,
}) => {
  await login(page, ALICE);
  await openApp(page, 'Agenda');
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

test('alice repeats an event every two weeks with a reminder, finds it, then copies one date', async ({
  page,
}, info) => {
  const title = `Répétition ${info.project.name} ${String(Date.now())}`;
  await login(page, ALICE);
  // Mardi 2 mars 2027.
  await openCalendar(page, 'view=month&date=2027-03-02');
  await page.getByRole('button', { name: 'Nouvel événement' }).click();
  const form = page.getByRole('dialog', { name: 'Nouvel événement' });
  await form.getByLabel('Titre').fill(title);
  await form.getByRole('group', { name: 'Début' }).getByLabel('Date').fill('2027-03-02');
  await form.getByRole('group', { name: 'Fin' }).getByLabel('Date').fill('2027-03-02');
  await form.getByLabel('Répétition').selectOption('weekly');
  await form.getByLabel('Toutes les … semaines').fill('2');
  await form.getByRole('checkbox', { name: 'jeudi' }).check();
  await form.getByLabel('S’arrête').selectOption('count');
  await form.getByLabel('Nombre de fois').fill('3');
  await form.getByRole('button', { name: 'Ajouter un rappel' }).click();
  await expectUsableScreen(page);
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(form).toBeHidden();
  for (const day of ['mardi 2', 'jeudi 4', 'mardi 16']) {
    await expect(
      dayCell(page, `${day} mars 2027`).getByRole('button', { name: new RegExp(title) }),
    ).toHaveCount(1);
  }
  await expect(page.getByRole('button', { name: new RegExp(title) })).toHaveCount(3);

  await page
    .getByRole('searchbox', { name: 'Chercher un événement' })
    .fill(title.replace('Répétition', 'repet'));
  const found = page.getByRole('main').getByRole('button', { name: new RegExp(title) });
  await expect(found).toHaveCount(1);
  await expect(found).toContainText('Toutes les 2 semaines, mardi et jeudi, 3 fois');
  await expectUsableScreen(page);
  await found.click();
  const details = page.getByRole('dialog', { name: title });
  await expect(details).toContainText('10 minutes avant');
  await expectUsableScreen(page);
  await details.getByRole('button', { name: 'Dupliquer' }).click();
  await form.getByLabel('Titre').fill(`${title} bis`);
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(form).toBeHidden();
  await expect(found).toHaveCount(2);

  for (const [name, action] of [
    [`${title} bis`, 'Supprimer'],
    [title, 'Supprimer'],
  ] as const) {
    await found.filter({ hasText: name }).first().click();
    const dialog = page.getByRole('dialog', { name, exact: true });
    await dialog.getByRole('button', { name: action }).click();
    await dialog.getByRole('button', { name: 'Oui, supprimer' }).click();
    await expect(dialog).toBeHidden();
  }
  await expect(found).toHaveCount(0);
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

  // Une date changée ailleurs n'empêche plus de changer les heures de la série (D-134).
  await meeting('lundi 4 janvier 2027').click();
  const details = page.getByRole('dialog', { name: 'Réunion d’équipe' });
  await expect(details.getByText('Toutes les semaines.')).toBeVisible();
  await details.getByRole('button', { name: 'Modifier' }).click();
  await details.getByRole('button', { name: 'Toute la série' }).click();
  const edit = page.getByRole('dialog', { name: "Modifier l'événement" });
  await expect(edit.getByLabel('Répétition')).toHaveValue('weekly');
  await expectUsableScreen(page);
});

test('alice repeats an event, changes the whole series, then deletes it', async ({
  page,
}, info) => {
  const title = `Yoga ${info.project.name} ${String(Date.now())}`;
  await login(page, ALICE);
  // À cheval sur le passage à l'heure d'été, en Europe comme en Amérique.
  await openCalendar(page, 'view=list&date=2027-03-09');
  await page.getByRole('button', { name: 'Nouvel événement' }).click();
  const form = page.getByRole('dialog', { name: 'Nouvel événement' });
  await form.getByLabel('Titre').fill(title);
  await form.getByLabel('Répétition').selectOption({ label: 'Par semaine' });
  await form.getByLabel('S’arrête').selectOption('until');
  await form.getByLabel('Dernier jour').fill('2027-03-30');
  await expectUsableScreen(page);
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(form).toBeHidden();
  const chips = page.getByRole('button', { name: new RegExp(title) });
  await expect(chips).toHaveCount(4);
  for (const chip of await chips.all()) await expect(chip).toContainText(/9:00\D+10:00/);

  await chips.nth(2).click();
  const details = page.getByRole('dialog', { name: title });
  await expect(details).toContainText('Toutes les semaines, jusqu’au mardi 30 mars 2027.');
  await details.getByRole('button', { name: 'Modifier' }).click();
  await details.getByRole('button', { name: 'Toute la série' }).click();
  const edit = page.getByRole('dialog', { name: "Modifier l'événement" });
  await edit.getByLabel('Dernier jour').fill('2027-03-16');
  await edit.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(edit).toBeHidden();
  await expect(chips).toHaveCount(2);

  await chips.first().click();
  await details.getByRole('button', { name: 'Supprimer' }).click();
  await details.getByRole('button', { name: 'Toute la série' }).click();
  await expect(chips).toHaveCount(0);
});

test('alice changes one date of a series, deletes another, then puts them all back in line', async ({
  page,
}, info) => {
  const title = `Piscine ${info.project.name} ${String(Date.now())}`;
  await login(page, ALICE);
  // Mardi 1er juin 2027.
  await openCalendar(page, 'view=month&date=2027-06-01');
  await page.getByRole('button', { name: 'Nouvel événement' }).click();
  const form = page.getByRole('dialog', { name: 'Nouvel événement' });
  await form.getByLabel('Titre').fill(title);
  for (const [group, time] of [
    ['Début', '10:00'],
    ['Fin', '11:00'],
  ] as const) {
    await form.getByRole('group', { name: group }).getByLabel('Date').fill('2027-06-01');
    await form.getByRole('group', { name: group }).getByLabel('Heure').fill(time);
  }
  await form.getByLabel('Répétition').selectOption('weekly');
  await form.getByLabel('S’arrête').selectOption('count');
  await form.getByLabel('Nombre de fois').fill('4');
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(form).toBeHidden();
  const on = (day: string) =>
    dayCell(page, `mardi ${day} juin 2027`).getByRole('button', { name: new RegExp(title) });
  const all = page.getByRole('button', { name: new RegExp(title) });
  await expect(all).toHaveCount(4);

  const details = page.getByRole('dialog', { name: title });
  await on('8').click();
  await details.getByRole('button', { name: 'Modifier' }).click();
  await expectUsableScreen(page);
  await details.getByRole('button', { name: 'Cette date' }).click();
  const one = page.getByRole('dialog', { name: 'Modifier cette date' });
  await one.getByRole('group', { name: 'Fin' }).getByLabel('Heure').fill('15:00');
  await one.getByRole('group', { name: 'Début' }).getByLabel('Heure').fill('14:00');
  await one.getByLabel('Lieu').fill('Bassin extérieur');
  await expectUsableScreen(page);
  await one.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(one).toBeHidden();
  await expect(on('8')).toContainText('14:00');
  await expect(on('1')).toContainText('10:00');

  await on('15').click();
  await details.getByRole('button', { name: 'Supprimer' }).click();
  await expectUsableScreen(page);
  await details.getByRole('button', { name: 'Cette date' }).click();
  await expect(details).toBeHidden();
  await expect(on('15')).toHaveCount(0);
  await expect(all).toHaveCount(3);

  // L'heure de la série change : la date à part garde la sienne, la date supprimée ne revient pas.
  const editSeries = async () => {
    await on('1').click();
    await details.getByRole('button', { name: 'Modifier' }).click();
    await details.getByRole('button', { name: 'Toute la série' }).click();
  };
  const series = page.getByRole('dialog', { name: "Modifier l'événement" });
  await editSeries();
  await series.getByRole('group', { name: 'Début' }).getByLabel('Heure').fill('09:00');
  await series.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(series).toBeHidden();
  await expect(on('1')).toContainText('9:00');
  await expect(on('8')).toContainText('14:00');
  await expect(all).toHaveCount(3);

  // Ses jours changent : NewGate demande avant de les remettre comme les autres.
  await editSeries();
  await series.getByLabel('Toutes les … semaines').fill('2');
  await series.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(series.getByText(/changées, ajoutées ou supprimées une à une/)).toBeVisible();
  await expectUsableScreen(page);
  await series.getByRole('button', { name: 'Enregistrer quand même' }).click();
  await expect(series).toBeHidden();
  await expect(on('15')).toHaveCount(1);
  await expect(on('8')).toHaveCount(0);

  await on('1').click();
  await details.getByRole('button', { name: 'Supprimer' }).click();
  await details.getByRole('button', { name: 'Toute la série' }).click();
  await expect(details).toBeHidden();
  await expect(all).toHaveCount(0);
});

test('alice draws, moves and stretches an event with the mouse, and undoes', async ({
  page,
  isMobile,
}, info) => {
  test.skip(isMobile || (page.viewportSize()?.width ?? 0) < 1024, 'gestes de souris');
  const title = `Souris ${info.project.name} ${String(Date.now())}`;
  await login(page, ALICE);
  await openCalendar(page, 'view=week&date=2027-05-04');
  // Dessiner demande un agenda où écrire : attendre leur liste.
  await expect(page.getByRole('button', { name: /^Modifier l’agenda/ }).first()).toBeVisible();
  const column = (day: string) => page.locator(`[data-column="${day}"]`);
  /** Point d'une heure dans la colonne d'un jour, une fois l'heure à l'écran. */
  const at = async (day: string, hour: number) => {
    const box = await column(day).boundingBox();
    if (box === null) throw new Error('colonne absente');
    return [box.x + box.width / 2, box.y + (hour / 24) * box.height] as const;
  };
  const drag = async (from: readonly [number, number], to: readonly [number, number]) => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 5 });
    await page.mouse.up();
  };
  await drag(await at('2027-05-04', 9), await at('2027-05-04', 10.5));
  const form = page.getByRole('dialog', { name: 'Nouvel événement' });
  await form.getByLabel('Titre').fill(title);
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(form).toBeHidden();
  const chip = page.getByRole('button', { name: new RegExp(title) });
  await expect(chip).toContainText('9:00 – 10:30');

  const saved = () =>
    page.waitForResponse((r) => r.request().method() === 'PATCH' && r.status() === 200);
  let done = saved();
  await drag(await at('2027-05-04', 9.5), await at('2027-05-05', 11.5));
  await done;
  await expect(column('2027-05-05').getByRole('button', { name: new RegExp(title) })).toContainText(
    '11:00 – 12:30',
  );
  await page.getByRole('button', { name: 'Annuler' }).click();
  await expect(column('2027-05-04').getByRole('button', { name: new RegExp(title) })).toContainText(
    '9:00 – 10:30',
  );

  const edge = await column('2027-05-04').locator('[data-item]', { hasText: title }).boundingBox();
  if (edge === null) throw new Error('événement absent');
  done = saved();
  await drag([edge.x + edge.width / 2, edge.y + edge.height - 3], await at('2027-05-04', 12));
  await done;
  await expect(chip).toContainText('9:00 – 12:00');
  await chip.click();
  const details = page.getByRole('dialog', { name: title });
  await details.getByRole('button', { name: 'Supprimer' }).click();
  await details.getByRole('button', { name: 'Oui, supprimer' }).click();
  await expect(chip).toHaveCount(0);
});

test('alice colours her calendar from the sidebar', async ({ page }) => {
  await login(page, ALICE);
  await openCalendar(page, 'view=month&date=2027-05-04');
  // Sous 1024 px, les agendas sont dans le tiroir du menu.
  const narrow = (page.viewportSize()?.width ?? 0) < 1024;
  const menu = page.getByRole('button', { name: 'Mois et agendas' });
  const edit = page.getByRole('button', { name: /^Modifier l’agenda/ }).first();
  if (narrow) await menu.click();
  await expectUsableScreen(page);
  await edit.click();
  const dialog = page.getByRole('dialog', { name: "Modifier l'agenda" });
  const violet = dialog.getByRole('radio', { name: 'Violet' });
  const next = (await violet.isChecked()) ? 'Vert' : 'Violet';
  await dialog.getByRole('radio', { name: next, exact: true }).check();
  await expectUsableScreen(page);
  await dialog.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  if (narrow) await menu.click();
  await edit.click();
  await expect(dialog.getByRole('radio', { name: next, exact: true })).toBeChecked();
});

test('alice hides her calendar for good, then downloads it', async ({ page }) => {
  await login(page, ALICE);
  await openCalendar(page, 'view=month&date=2027-05-04');
  // Sous 1024 px, les agendas sont dans le tiroir du menu.
  const narrow = (page.viewportSize()?.width ?? 0) < 1024;
  const openMenu = async () => {
    if (narrow) await page.getByRole('button', { name: 'Mois et agendas' }).click();
  };
  await openMenu();
  const own = page.getByRole('checkbox', { name: 'Agenda', exact: true });
  await own.uncheck();
  await page.reload();
  await openMenu();
  await expect(own).not.toBeChecked();
  await expect(page.getByText('Aucun événement sur cette période.')).toBeAttached();
  await own.check();

  await page.getByRole('button', { name: 'Modifier l’agenda « Agenda »' }).click();
  const dialog = page.getByRole('dialog', { name: "Modifier l'agenda" });
  await expect(dialog.getByRole('button', { name: 'Télécharger (.ics)' })).toBeVisible();
  await expectUsableScreen(page);
  const started = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Télécharger (.ics)' }).click();
  const file = await started;
  expect(file.suggestedFilename()).toBe('Agenda.ics');
  const ics = await readFile(await file.path(), 'utf8');
  expect(ics).toMatch(/^BEGIN:VCALENDAR\r\n/);
  expect(ics).toMatch(/END:VCALENDAR\r\n$/);
});

test('month and week stay readable with long titles, phone included', async ({ page }) => {
  await login(page, ALICE);
  // Dimanche, dernière colonne : ce qui dépasse de la pastille sort de la page.
  const sunday = '2027-02-07';
  const event = (id: string, allDay: boolean) => ({
    eventId: id,
    occurrenceId: id,
    calendarId: 'a',
    title: 'Assemblée générale de l’association de quartier',
    start: allDay ? sunday : `${sunday}T09:00:00`,
    end: allDay ? '2027-02-08' : `${sunday}T11:00:00`,
    allDay,
    timeZone: allDay ? null : 'Europe/Paris',
    recurring: false,
  });
  await page.route('**/api/v1/calendar/**', (route) =>
    route.fulfill({
      json: route.request().url().includes('/calendars')
        ? { items: [{ id: 'a', name: 'Association de quartier', color: null, isDefault: true }] }
        : { items: [event('1', true), event('2', false)], truncated: false },
    }),
  );
  for (const view of ['month', 'week']) {
    await openCalendar(page, `view=${view}&date=2027-02-02`);
    await expect(page.getByRole('main').getByRole('button', { name: /Assemblée/ })).toHaveCount(2);
    await expectUsableScreen(page);
  }
  // Vue semaine : le numéro du jour se lit en entier dans sa colonne.
  const day = page.getByRole('main').getByRole('button', { name: 'dimanche 7 février 2027' });
  await expect(day).toContainText('7');
  expect(await day.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
});
