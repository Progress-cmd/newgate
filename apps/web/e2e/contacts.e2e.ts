// Parcours de l'appli Contacts (phase 2.1), sur ordinateur et mobile : création, recherche sans
// accents, modification, suppression annulée puis faite, import du .vcf Android du corpus, cloisonnement (Bob : 404).
import { join } from 'node:path';
import { ALICE, BOB, expect, expectUsableScreen, login, openApp, test } from './fixtures.ts';
import { largeImage } from '../../../tools/compat/viewer/build.ts';

const ANDROID_VCF = join(import.meta.dirname, '../../../tools/compat/contacts/android.vcf');

test('alice manages a contact; bob cannot open it', async ({ page, browser }, info) => {
  // Un nom de famille par exécution : les comptes de démonstration sont partagés.
  const family = `Durand ${info.project.name} ${String(Date.now())}`;
  const full = `Hélène ${family}`;
  // Une adresse déjà présente dans une autre fiche ferait demander confirmation.
  const email = `helene.${String(Date.now())}@example.org`;
  await login(page, ALICE);
  await openApp(page, 'Contacts');
  await expect(page.getByRole('heading', { level: 1, name: 'Contacts' })).toBeVisible();
  await expectUsableScreen(page);

  await page.getByRole('button', { name: 'Nouveau contact' }).click();
  const form = page.getByRole('dialog', { name: 'Nouveau contact' });
  await form.getByLabel('Prénom').fill('Hélène');
  await form.getByLabel('Nom', { exact: true }).fill(family);
  await form.getByRole('button', { name: 'Ajouter une adresse e-mail' }).click();
  const address = form.getByLabel('Adresse e-mail 1', { exact: true });
  await address.fill(email);
  // Assez large pour relire ce qu'on tape, téléphone compris.
  expect((await address.boundingBox())?.width).toBeGreaterThan(180);
  await expectUsableScreen(page);
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(form).toBeHidden();

  await page
    .getByRole('searchbox', { name: 'Rechercher un contact' })
    .fill(`helene ${family.toLowerCase()}`);
  const link = page.getByRole('link', { name: new RegExp(full) });
  await expect(link).toHaveCount(1);
  await link.click();
  await expect(page.getByRole('heading', { level: 1, name: full })).toBeVisible();
  await expect(page.getByRole('link', { name: email, exact: true })).toHaveAttribute(
    'href',
    /^(mailto:helene\.|\/mail\/compose$)/,
  );
  await expectUsableScreen(page);
  const cardUrl = page.url();

  await page.getByRole('button', { name: 'Modifier' }).click();
  const edit = page.getByRole('dialog', { name: 'Modifier le contact' });
  await edit.getByRole('button', { name: 'Ajouter un numéro' }).click();
  await edit.getByLabel('Numéro 1', { exact: true }).fill('+33 6 12 34 56 78');
  // Le bouton qui retire un numéro reste sur la ligne de son champ.
  const number = await edit.getByLabel('Numéro 1', { exact: true }).boundingBox();
  const bin = await edit.getByRole('button', { name: 'Retirer le numéro 1' }).boundingBox();
  expect(bin?.y).toBeLessThan((number?.y ?? 0) + (number?.height ?? 0));
  await edit.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(edit).toBeHidden();
  await expect(page.getByRole('link', { name: '+33 6 12 34 56 78' })).toHaveAttribute(
    'href',
    'tel:+33612345678',
  );

  // Bob (autre tenant) : la fiche d'Alice n'existe pas pour lui.
  const bobContext = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'fr-FR' });
  const bob = await bobContext.newPage();
  await login(bob, BOB);
  await bob.goto(cardUrl);
  await expect(bob.getByText(/introuvable/)).toBeVisible();
  await expect(bob.getByText(full)).toHaveCount(0);
  await bobContext.close();

  // Supprimer se défait tant que le message est là ; le fermer supprime pour de bon.
  const remove = page.getByRole('button', { name: 'Supprimer' });
  await remove.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Contacts' })).toBeVisible();
  await expect(link).toHaveCount(0);
  await page.getByRole('button', { name: 'Annuler' }).click();
  await link.click();
  await expect(page.getByRole('heading', { level: 1, name: full })).toBeVisible();
  await remove.click();
  const deleted = page.waitForResponse((r) => r.request().method() === 'DELETE');
  await page.getByRole('button', { name: 'Fermer la notification' }).click();
  expect((await deleted).status()).toBe(204);
  await page.reload();
  await page.getByRole('searchbox', { name: 'Rechercher un contact' }).fill(family.toLowerCase());
  await expect(page.getByText('Aucun contact ne correspond à cette recherche.')).toBeVisible();
});

test('alice fills a complete card: photo, addresses, birthday and website', async ({
  page,
}, info) => {
  const family = `Roux ${info.project.name} ${String(Date.now())}`;
  await login(page, ALICE);
  await openApp(page, 'Contacts');
  // Une vraie image, plus large que haute, que le navigateur recadre et réduit. Pas une capture de la page :
  // sur WebKit, Playwright y pose un style que la CSP refuse.
  const picture = largeImage(1600, 900);
  await page.getByRole('button', { name: 'Nouveau contact' }).click();
  const form = page.getByRole('dialog', { name: 'Nouveau contact' });
  await form.getByLabel('Prénom').fill('Léa');
  await form.getByLabel('Nom', { exact: true }).fill(family);
  await form
    .locator('input[type=file]')
    .setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: picture });
  await expect(form.getByRole('button', { name: 'Changer la photo' })).toBeVisible();
  await expect(form.locator('img')).toHaveJSProperty('naturalWidth', 512);
  await form.getByRole('button', { name: 'Ajouter une adresse postale' }).click();
  await form.getByRole('group', { name: 'Adresse 1' }).getByLabel('Ville').fill('Lyon');
  await form.getByRole('button', { name: 'Ajouter une adresse postale' }).click();
  const second = form.getByRole('group', { name: 'Adresse 2' });
  await second.getByLabel("Type de l'adresse 2").selectOption('Travail');
  await second.getByLabel('Rue').fill('2 rue B');
  await form.getByLabel('Jour').fill('29');
  await form.getByLabel('Mois').selectOption('février');
  await form.getByLabel('Fonction').fill('Directrice');
  await form.getByRole('button', { name: 'Ajouter un site web' }).click();
  await form.getByLabel('Site web 1', { exact: true }).fill('lea.example.org');
  await expectUsableScreen(page);
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(form).toBeHidden();

  await page.getByRole('searchbox', { name: 'Rechercher un contact' }).fill(family);
  await page.getByRole('link', { name: new RegExp(family) }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Léa ${family}` })).toBeVisible();
  // La photo revient du serveur, sous une forme que la CSP de la page accepte.
  const photo = page.locator('main img[src^="data:image/jpeg"]');
  await expect(photo).toHaveJSProperty('naturalWidth', 512);
  await expect(photo).toHaveJSProperty('naturalHeight', 512);
  await expect(page.getByText('29 février')).toBeVisible();
  await expect(page.getByText('Directrice')).toBeVisible();
  await expect(page.getByText('2 rue B', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /lea\.example\.org/ })).toHaveAttribute(
    'href',
    'https://lea.example.org',
  );
  await expectUsableScreen(page);

  // Née un 29 février : l'agenda la montre le 28 en 2027, et ramène à sa fiche.
  await page.goto('/calendar?view=day&date=2027-02-28');
  await page.getByRole('button', { name: `Léa ${family}, anniversaire` }).click();
  const birthday = page.getByRole('dialog', { name: `Léa ${family}, anniversaire` });
  await expectUsableScreen(page);
  await birthday.getByRole('link', { name: 'Ouvrir la fiche' }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Léa ${family}` })).toBeVisible();

  await page.getByRole('button', { name: 'Modifier' }).click();
  const edit = page.getByRole('dialog', { name: 'Modifier le contact' });
  await edit.getByRole('button', { name: "Retirer l'adresse 1" }).click();
  await edit.getByRole('button', { name: 'Retirer la photo' }).click();
  await edit.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(edit).toBeHidden();
  await expect(photo).toHaveCount(0);
  await expect(page.getByText('Lyon')).toHaveCount(0);
  await expect(page.getByText('2 rue B', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Supprimer' }).click();
  const deleted = page.waitForResponse((r) => r.request().method() === 'DELETE');
  await page.getByRole('button', { name: 'Fermer la notification' }).click();
  expect((await deleted).status()).toBe(204);
});

test('alice files contacts in a group, renames it, writes to it and removes it', async ({
  page,
}, info) => {
  const stamp = `${info.project.name} ${String(Date.now())}`;
  const group = `Chorale ${stamp}`;
  const renamed = `Choeur ${stamp}`;
  await login(page, ALICE);
  await openApp(page, 'Contacts');
  for (const [given, inGroup] of [
    ['Ana', true],
    ['Bilal', false],
  ] as const) {
    await page.getByRole('button', { name: 'Nouveau contact' }).click();
    const form = page.getByRole('dialog', { name: 'Nouveau contact' });
    await form.getByLabel('Prénom').fill(given);
    await form.getByLabel('Nom', { exact: true }).fill(stamp);
    await form.getByRole('button', { name: 'Ajouter une adresse e-mail' }).click();
    await form
      .getByLabel('Adresse e-mail 1', { exact: true })
      .fill(`${given.toLowerCase()}.${String(Date.now())}@example.org`);
    if (inGroup) await form.getByLabel('Nouveau groupe').fill(group);
    await expectUsableScreen(page);
    await form.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(form).toBeHidden();
  }

  // Le second contact rejoint le groupe depuis la sélection.
  await page.getByRole('searchbox', { name: 'Rechercher un contact' }).fill(`Bilal ${stamp}`);
  await page
    .getByRole('checkbox', { name: `Sélectionner « Bilal ${stamp} »` })
    .check({ force: true });
  await page.getByRole('button', { name: 'Groupes des contacts choisis' }).click();
  const dialog = page.getByRole('dialog', { name: 'Groupes des contacts choisis' });
  await dialog.getByRole('checkbox', { name: group }).check();
  await expectUsableScreen(page);
  await dialog.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Tout désélectionner' }).click();
  await page.getByRole('searchbox', { name: 'Rechercher un contact' }).fill('');

  const menu = page.getByRole('button', { name: 'Carnets et groupes' });
  const openGroup = async (name: string) => {
    if (await menu.isVisible()) await menu.click();
    await page.getByRole('list', { name: 'Groupes' }).getByRole('button', { name }).click();
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  };
  await openGroup(group);
  const list = page.getByRole('list', { name: 'Liste des contacts' });
  await expect(list.getByRole('link')).toHaveCount(2);
  await expectUsableScreen(page);

  await page.getByRole('button', { name: 'Renommer le groupe' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill(renamed);
  await page.getByRole('dialog').getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByRole('heading', { level: 1, name: renamed })).toBeVisible();
  await expect(list.getByRole('link')).toHaveCount(2);

  await page.getByRole('button', { name: 'Écrire au groupe' }).click();
  const to = page.getByRole('combobox', { name: 'À', exact: true });
  await expect(to).toHaveValue(/Ana .*@example\.org.*Bilal .*@example\.org/);
  await page.goto('/contacts');
  await expect(page.getByRole('heading', { level: 1, name: 'Contacts' })).toBeVisible();

  await openGroup(renamed);
  await page.getByRole('button', { name: 'Retirer le groupe' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Retirer le groupe' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Contacts' })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Rechercher un contact' }).fill(stamp);
  await expect(list.getByRole('link')).toHaveCount(2);

  for (const given of ['Ana', 'Bilal']) {
    await page
      .getByRole('checkbox', { name: `Sélectionner « ${given} ${stamp} »` })
      .check({ force: true });
  }
  await page.getByRole('button', { name: 'Supprimer' }).click();
  const deleted = page.waitForResponse((r) => r.request().method() === 'DELETE');
  await page.getByRole('button', { name: 'Fermer la notification' }).click();
  expect((await deleted).status()).toBe(204);
});

test('alice sees what a merge gives, then merges two cards of the same person', async ({
  page,
}, info) => {
  const stamp = `${info.project.name} ${String(Date.now())}`;
  const email = `lea.${String(Date.now())}@example.org`;
  // Propre à cet essai : un numéro commun à deux « Léa » suffirait à les rapprocher.
  const number = `06${String(Date.now()).slice(-8)}`;
  await login(page, ALICE);
  await openApp(page, 'Contacts');
  for (const [given, phone] of [
    ['Léa', number],
    ['Léana', ''],
  ] as const) {
    await page.getByRole('button', { name: 'Nouveau contact' }).click();
    const form = page.getByRole('dialog', { name: 'Nouveau contact' });
    await form.getByLabel('Prénom').fill(given);
    await form.getByLabel('Nom', { exact: true }).fill(stamp);
    await form.getByRole('button', { name: 'Ajouter une adresse e-mail' }).click();
    await form.getByLabel('Adresse e-mail 1', { exact: true }).fill(email);
    if (phone !== '') {
      await form.getByRole('button', { name: 'Ajouter un numéro' }).click();
      await form.getByLabel('Numéro 1', { exact: true }).fill(phone);
    }
    await form.getByRole('button', { name: 'Enregistrer' }).click();
    // La seconde fiche a l'adresse de la première : l'écran prévient, sans empêcher.
    if (phone === '') await form.getByRole('button', { name: 'Enregistrer quand même' }).click();
    await expect(form).toBeHidden();
  }

  await page.getByRole('button', { name: 'Doublons' }).click();
  const found = page.getByRole('dialog', { name: 'Doublons' });
  const set = found.getByRole('listitem').filter({ hasText: `Léana ${stamp}` });
  await expect(set.first()).toContainText('même adresse e-mail');
  await expectUsableScreen(page);
  await set.getByRole('button', { name: /^Comparer/ }).click();

  const merge = page.getByRole('dialog', { name: 'Fusionner des fiches' });
  await merge.getByRole('radio', { name: `Léana ${stamp}` }).check();
  const result = merge.getByRole('region', { name: 'Résultat' });
  await expect(result).toContainText(`Léana ${stamp}`);
  await expect(result).toContainText(number);
  await expect(merge.getByText(`le nom « Léa ${stamp} »`)).toBeVisible();
  await expectUsableScreen(page);
  await merge.getByRole('button', { name: 'Fusionner' }).click();
  await expect(found).toBeVisible();
  await expect(found.getByText(stamp)).toHaveCount(0);
  await found.getByRole('button', { name: 'Fermer' }).last().click();

  await page.getByRole('searchbox', { name: 'Rechercher un contact' }).fill(stamp);
  const list = page.getByRole('list', { name: 'Liste des contacts' });
  await expect(list.getByRole('link')).toHaveCount(1);
  await page
    .getByRole('checkbox', { name: `Sélectionner « Léana ${stamp} »` })
    .check({ force: true });
  await page.getByRole('button', { name: 'Supprimer' }).click();
  const deleted = page.waitForResponse((r) => r.request().method() === 'DELETE');
  await page.getByRole('button', { name: 'Fermer la notification' }).click();
  expect((await deleted).status()).toBe(204);
});

test('alice imports the Android export, accents included', async ({ page }) => {
  await login(page, ALICE);
  await page.goto('/contacts');
  await page.getByRole('button', { name: 'Importer un fichier .vcf' }).click();
  const dialog = page.getByRole('dialog', { name: 'Importer un fichier .vcf' });
  await dialog.getByLabel('Fichier .vcf').setInputFiles(ANDROID_VCF);
  await dialog.getByRole('button', { name: 'Importer', exact: true }).click();
  // Compte partagé : le premier import crée, les suivants trouvent les contacts déjà présents.
  await expect(dialog.getByText(/importés?$/)).toBeVisible();
  await expect(dialog.getByText(/refusé/)).toHaveText('0 refusé');
  await expectUsableScreen(page);
  await dialog.getByRole('button', { name: 'Fermer' }).click();
  await page.getByRole('searchbox', { name: 'Rechercher un contact' }).fill('levesque');
  await expect(page.getByRole('link', { name: /François Lévesque/ }).first()).toBeVisible();
});

test('2 000 contacts: the first page shows in less than 2 s', async ({ page }) => {
  // Carnet servi par interception, page par page comme l'API : seul le navigateur est mesuré.
  const all = Array.from({ length: 2000 }, (_, i) => ({
    id: `perf-${String(i)}`,
    addressBookId: 'perf',
    name: { full: `Contact ${String(i).padStart(4, '0')}` },
    emails: [],
    phones: [],
  }));
  await page.route(/\/api\/v1\/contacts(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get('cursor') ?? '0');
    const limit = Number(url.searchParams.get('limit') ?? '100');
    const next = offset + limit < all.length ? String(offset + limit) : null;
    await route.fulfill({ json: { items: all.slice(offset, offset + limit), next } });
  });
  await login(page, ALICE);
  const started = Date.now();
  await openApp(page, 'Contacts');
  await expect(
    page.getByRole('list', { name: 'Liste des contacts' }).getByRole('link'),
  ).toHaveCount(200);
  expect(Date.now() - started).toBeLessThan(2000);
});
