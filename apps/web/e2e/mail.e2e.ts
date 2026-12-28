// Parcours de l'appli Mail (phase 2.2), sur ordinateur et mobile : Alice écrit à Bob (autre
// organisation) avec une pièce jointe, Bob répond, Alice lit ; messages hostiles sans effet.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { connect } from 'node:tls';
import type { Page } from '@playwright/test';
import { ALICE, APP, BOB, expect, expectUsableScreen, login, openApp, test } from './fixtures.ts';

const CORPUS = join(import.meta.dirname, '../../../tools/compat/mail/xss');
/** CA de dev, exportée par `pnpm dev:infra`, et nom porté par le certificat de Stalwart. */
const CA_FILE = join(import.meta.dirname, '../../../infra/compose/.local/caddy-root.crt');
const MAIL_HOST = 'dav.newgate.localhost';
const FRAME = 'iframe[title^="Contenu du message"]';

/** Crée un mot de passe d'application « Mail » par la page Synchronisation. */
async function createMailPassword(page: Page, label: string): Promise<string> {
  await page.goto('/sync');
  await page.getByRole('radio', { name: 'Mail' }).check();
  await page.getByLabel("Nom de l'appareil").fill(label);
  await page.getByRole('button', { name: 'Créer un mot de passe' }).click();
  const secret = page
    .getByRole('region', { name: `Mot de passe pour « ${label} »` })
    .locator('code');
  await expect(secret).toHaveText(/\S{8,}/);
  return (await secret.textContent()) ?? '';
}

async function revokePassword(page: Page, label: string): Promise<void> {
  await page.goto('/sync');
  await page.getByRole('button', { name: `Révoquer ${label}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Révoquer' }).click();
  await expect(page.getByRole('button', { name: `Révoquer ${label}` })).toHaveCount(0);
}

/** Message à déposer ; `draft` : dans les Brouillons, comme écrit par un autre logiciel. */
interface Deposited {
  subject: string;
  html: string;
  draft?: boolean;
  from?: string;
  /** Échange auquel il appartient. */
  thread?: string;
  /** Invitation que porte le message. */
  ics?: string;
}

const base64 = (text: string) => Buffer.from(text).toString('base64').replace(/.{76}/g, '$&\r\n');

/**
 * Dépose des messages par IMAP, tels quels : en développement, le port SMTP d'entrée exige une
 * authentification, et l'en-tête de contrôle d'un vrai relais entrant est donc écrit ici.
 */
async function append(user: string, password: string, messages: Deposited[]): Promise<void> {
  const ca = await readFile(CA_FILE);
  const socket = connect({ host: '127.0.0.1', port: 993, servername: MAIL_HOST, ca });
  socket.setEncoding('utf8');
  const replies = socket[Symbol.asyncIterator]() as AsyncIterator<string>;
  let buffer = '';
  const expectReply = async (wanted: RegExp) => {
    while (!wanted.test(buffer)) {
      if (/^a\d* (NO|BAD)/m.test(buffer)) throw new Error(`IMAP refusé : ${buffer}`);
      const next: IteratorResult<string, unknown> = await replies.next();
      if (next.done === true) throw new Error(`IMAP fermé après : ${buffer}`);
      buffer += next.value;
    }
    buffer = '';
  };
  try {
    await expectReply(/^\* OK.*\r\n/m);
    socket.write(`a0 LOGIN "${user}" "${password}"\r\n`);
    await expectReply(/^a0 OK.*\r\n/m);
    for (const [n, message] of messages.entries()) {
      const {
        subject,
        html,
        draft = false,
        from = 'Mallory <x@autre.test>',
        thread,
        ics,
      } = message;
      const parts = [
        { type: 'text/html; charset=utf-8', content: html },
        ...(ics === undefined
          ? []
          : [{ type: 'text/calendar; charset=utf-8; method=REQUEST', content: ics }]),
      ].map(({ type, content }) =>
        [`Content-Type: ${type}`, 'Content-Transfer-Encoding: base64', '', base64(content)].join(
          '\r\n',
        ),
      );
      const raw = [
        'Authentication-Results: mx.newgate.localhost;',
        '\tdmarc=fail header.from=autre.test policy.dmarc=none',
        `From: ${from}`,
        ...(thread === undefined ? [] : [`References: <${thread}@autre.test>`]),
        `To: <${user}>`,
        `Subject: ${subject}`,
        `Message-ID: <${randomUUID()}@autre.test>`,
        `Date: ${new Date().toUTCString()}`,
        'MIME-Version: 1.0',
        'Content-Type: multipart/alternative; boundary=parts',
        '',
        ...parts.map((part) => `--parts\r\n${part}`),
        '--parts--',
        '',
      ].join('\r\n');
      const tag = `a${String(n + 1)}`;
      const target = draft ? 'Drafts (\\Draft \\Seen)' : 'INBOX';
      socket.write(`${tag} APPEND ${target} {${String(Buffer.byteLength(raw))}}\r\n`);
      await expectReply(/^\+.*\r\n/m);
      socket.write(`${raw}\r\n`);
      await expectReply(new RegExp(`^${tag} OK.*\\r\\n`, 'm'));
    }
  } finally {
    socket.destroy();
  }
}

/** Le message ouvert : seul à l'écran sur mobile, à côté de la liste sur ordinateur. */
const pane = (page: Page) => page.getByRole('region', { name: 'Message ouvert' });

/** Dépose des messages dans la boîte de la personne connectée, avec un mot de passe d'application le temps de le faire. */
async function deposit(
  page: Page,
  label: string,
  messages: Deposited[],
  to = 'alice@newgate.localhost',
): Promise<void> {
  const password = await createMailPassword(page, label);
  try {
    await append(to, password, messages);
  } finally {
    await revokePassword(page, label);
  }
}

/** Met le message ouvert à la corbeille : le suivant s'ouvre, ou la liste revient sur petit écran. */
async function trashOpened(page: Page): Promise<void> {
  await pane(page).getByRole('button', { name: 'Supprimer', exact: true }).click();
  await expect(page.getByText('1 message mis à la corbeille.').first()).toBeVisible();
}

/** Ouvre le message de ce sujet, arrivé dans la boîte de réception ou les Indésirables. */
async function openMessage(page: Page, subject: string): Promise<void> {
  const link = page.getByRole('link', { name: subject });
  for (const folder of ['Boîte de réception', 'Indésirables', 'Boîte de réception']) {
    await page.goto('/mail');
    await expect(page.getByRole('link', { name: 'Nouveau message' })).toBeVisible();
    const toggle = page.getByRole('button', { name: 'Dossiers' });
    if (await toggle.isVisible()) await toggle.click();
    await page
      .getByRole('navigation', { name: 'Dossiers' })
      .getByRole('link', { name: new RegExp(`^${folder}`) })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: folder })).toBeVisible();
    await expect(page.getByRole('status')).toHaveCount(0);
    if (await link.first().isVisible()) break;
  }
  // Bornée : `awaitMessage` recommence tant que le message n'est pas arrivé.
  await link.first().click({ timeout: 10_000 });
  await expect(page.getByRole('heading', { level: 1, name: subject })).toBeVisible();
}

/** Ouvre un message qui passe par la file d'envoi de Stalwart : il peut arriver un peu après. */
async function awaitMessage(page: Page, subject: string): Promise<void> {
  await expect(() => openMessage(page, subject)).toPass({ timeout: 60_000 });
}

/** Texte d'un message en cours d'écriture. */
const field = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });

/** Écrit et envoie un message court ; `from` choisit l'adresse d'expédition. */
async function sendMail(
  page: Page,
  { from, to, subject }: { from?: string; to: string; subject: string },
): Promise<void> {
  await page.goto('/mail');
  await page.getByRole('link', { name: 'Nouveau message' }).click();
  if (from !== undefined) {
    await page.getByLabel('De', { exact: true }).selectOption({ label: from });
  }
  await page.getByLabel('À', { exact: true }).fill(to);
  await page.getByLabel('Objet').fill(subject);
  // Au début, sans toucher à la signature.
  await field(page).pressSequentially(`Texte de ${subject}`);
  await page.getByRole('button', { name: 'Envoyer' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Boîte de réception' })).toBeVisible();
}

test('alice writes to bob with a file, bob replies, alice reads the answer', async ({
  page,
  browser,
}, info) => {
  const subject = `Réunion d’été ${info.project.name} ${String(Date.now())}`;
  const file = Buffer.from(`contenu ${subject}`);
  await login(page, ALICE);
  await openApp(page, 'Mail');
  await expect(page.getByRole('heading', { level: 1, name: 'Boîte de réception' })).toBeVisible();
  await expectUsableScreen(page);
  // Fenêtre basse, comme un zoom à 400 % : le bouton « Nouveau message » rejoint la page.
  const size = page.viewportSize() ?? { width: 1280, height: 720 };
  await page.setViewportSize({ width: 320, height: 256 });
  await expect(page.getByRole('heading', { level: 1, name: 'Boîte de réception' })).toBeVisible();
  await expectUsableScreen(page);
  await page.setViewportSize(size);

  await page.getByRole('link', { name: 'Nouveau message' }).click();
  await page.getByLabel('À', { exact: true }).fill('Bob <bob@newgate.localhost>');
  await page.getByLabel('Objet').fill(subject);
  // Un mot en gras, puis une liste, à la barre d'outils et au clavier.
  const bold = page.getByRole('button', { name: 'Gras' });
  await field(page).pressSequentially('Bonjour ');
  await bold.click();
  await expect(bold).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.type('Bob');
  await bold.click();
  await page.keyboard.type(', voici le plan.');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Liste à puces' }).click();
  await page.keyboard.type('le matin');
  await page.keyboard.press('Enter');
  await page.keyboard.type('le soir');
  await expect(field(page).getByRole('listitem')).toHaveCount(2);
  await page
    .getByLabel('Joindre des fichiers')
    .setInputFiles({ name: 'plan été.txt', mimeType: 'text/plain', buffer: file });
  await expect(page.getByRole('list', { name: 'Pièces jointes' })).toContainText('plan été.txt');
  await expect(page.getByRole('main').getByText('Brouillon enregistré')).toBeVisible();
  await expectUsableScreen(page);
  // L'adresse de la page suit le brouillon : un rechargement le retrouve.
  await page.reload();
  await expect(page.getByLabel('Objet')).toHaveValue(subject);
  await expect(field(page).locator('strong').first()).toHaveText('Bob');
  await expect(field(page).getByRole('listitem')).toHaveText(['le matin', 'le soir']);
  await expect(page.getByRole('list', { name: 'Pièces jointes' })).toContainText('plan été.txt');
  await page.getByRole('button', { name: 'Envoyer' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Boîte de réception' })).toBeVisible();

  const bobContext = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'fr-FR' });
  const bob = await bobContext.newPage();
  await login(bob, BOB);
  await openMessage(bob, subject);
  await expect(pane(bob).getByText('<alice@newgate.localhost>')).toBeVisible();
  const read = bob.frameLocator(FRAME);
  await expect(read.locator('strong').first()).toHaveText('Bob');
  await expect(read.getByRole('listitem')).toHaveText(['le matin', 'le soir']);
  const downloading = bob.waitForEvent('download');
  await bob.getByRole('button', { name: 'Télécharger plan été.txt' }).click();
  const download = await downloading;
  expect(new URL(download.url()).hostname).toBe('content.newgate.localhost');
  expect(download.suggestedFilename()).toBe('plan été.txt');
  expect(await readFile(await download.path())).toEqual(file);

  await bob.getByRole('link', { name: 'Répondre', exact: true }).click();
  await expect(field(bob)).toContainText('Alice Acme a écrit :');
  // Citée en texte : rien de la mise en forme reçue n'est repris.
  await expect(field(bob).locator('blockquote')).toContainText('Bonjour Bob, voici le plan.');
  await expect(field(bob).locator('blockquote strong')).toHaveCount(0);
  await field(bob).pressSequentially('Bien reçu.');
  await bob.getByRole('button', { name: 'Envoyer' }).click();
  await expect(bob.getByRole('heading', { level: 1, name: 'Boîte de réception' })).toBeVisible();
  await bobContext.close();

  await openMessage(page, `Re: ${subject}`);
  // Sans mise en forme, la réponse est partie en texte simple.
  await expect(pane(page).getByText('Bien reçu.')).toBeVisible();
  await expect(page.locator(FRAME)).toHaveCount(0);
  await expectUsableScreen(page);
  // L'échange (D-108) : son propre envoi, replié, au-dessus ; il ne charge son cadre que déplié.
  const lines = pane(page).getByRole('list', { name: 'Messages de la conversation' });
  await expect(lines.locator('[data-message]')).toHaveCount(2);
  await lines.getByRole('button', { name: /^moi/ }).click();
  await expect(page.frameLocator(FRAME).locator('strong').first()).toHaveText('Bob');
  await expectUsableScreen(page);
  const url = page.url();
  await trashOpened(page);
  await expect(page.getByRole('link', { name: `Re: ${subject}` })).toHaveCount(0);
  expect(url).toContain(`${APP}/mail/`);
});

test('hostile messages run nothing, contact nobody and cannot reach the app', async ({
  page,
}, info) => {
  const files = ['dompurify.json', 'newgate.json'].map((name) =>
    readFile(join(CORPUS, name), 'utf8'),
  );
  const vectors = (await Promise.all(files)).flatMap((raw) => JSON.parse(raw) as string[]);
  const marker = `Corpus ${info.project.name} ${String(Date.now())}`;
  // Quatre messages : un vecteur non refermé n'avale pas tous les suivants.
  const groups = [0, 1, 2, 3].map((n) => vectors.filter((_, i) => i % 4 === n));
  const strangers: string[] = [];
  let dialogs = 0;
  page.on('request', (request) => {
    const { protocol, hostname } = new URL(request.url());
    if (protocol === 'data:' || protocol === 'blob:') return;
    if (!/(^|\.)newgate\.localhost$/.test(hostname)) strangers.push(request.url());
  });
  page.on('dialog', (dialog) => {
    dialogs += 1;
    void dialog.dismiss();
  });
  await login(page, ALICE);
  await deposit(
    page,
    marker,
    groups.map((group, n) => ({
      subject: `${marker} n${String(n)}`,
      html: `<p>Début ${String(n)}</p>${group.map((v) => `<div>${v}</div>`).join('\n')}`,
    })),
  );
  for (const n of groups.keys()) {
    await openMessage(page, `${marker} n${String(n)}`);
    // Adresse réelle et avertissement : le contrôle DMARC a échoué.
    await expect(page.getByRole('alert')).toContainText('x@autre.test');
    const frame = page.locator(FRAME);
    await expect(frame).toHaveAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox');
    await expect(page.frameLocator(FRAME).getByText(`Début ${String(n)}`)).toBeVisible();
    await page.waitForLoadState('networkidle');
    const content = page.frameLocator(FRAME).locator(':root');
    expect(await content.evaluate(() => globalThis.origin)).toBe('null');
    await expect(content.locator('script,iframe,object,embed,form,link,svg,math,base')).toHaveCount(
      0,
    );
    if (n === 0) await expectUsableScreen(page);
    await trashOpened(page);
  }
  expect(strangers).toEqual([]);
  expect(dialogs).toBe(0);
});

test('hostile drafts written elsewhere run nothing in the editor', async ({ page }, info) => {
  const files = ['dompurify.json', 'newgate.json'].map((name) =>
    readFile(join(CORPUS, name), 'utf8'),
  );
  const vectors = (await Promise.all(files)).flatMap((raw) => JSON.parse(raw) as string[]);
  const marker = `Brouillon ${info.project.name} ${String(Date.now())}`;
  const strangers: string[] = [];
  let dialogs = 0;
  page.on('request', (request) => {
    const { protocol, hostname } = new URL(request.url());
    if (protocol === 'data:' || protocol === 'blob:') return;
    if (!/(^|\.)newgate\.localhost$/.test(hostname)) strangers.push(request.url());
  });
  page.on('dialog', (dialog) => {
    dialogs += 1;
    void dialog.dismiss();
  });
  await login(page, ALICE);
  const groups = [0, 1, 2, 3].map((n) => vectors.filter((_, i) => i % 4 === n));
  await deposit(
    page,
    marker,
    groups.map((group, n) => ({
      subject: `${marker} n${String(n)}`,
      html: `<p>Début ${String(n)}</p>${group.map((v) => `<div>${v}</div>`).join('\n')}`,
      draft: true,
    })),
  );
  for (const n of groups.keys()) {
    await page.goto('/mail');
    const toggle = page.getByRole('button', { name: 'Dossiers', exact: true });
    await expect(page.getByRole('link', { name: 'Nouveau message' })).toBeVisible();
    if (await toggle.isVisible()) await toggle.click();
    await page
      .getByRole('navigation', { name: 'Dossiers' })
      .getByRole('link', { name: /^Brouillons/ })
      .click();
    await page.getByRole('link', { name: `${marker} n${String(n)}` }).click();
    await expect(field(page)).toContainText(`Début ${String(n)}`);
    // Dans l'origine de l'appli : seul ce que l'éditeur sait écrire y entre.
    const foreign = await field(page).evaluate((root) =>
      [...root.querySelectorAll('*')].flatMap((element) => {
        const known = /^(DIV|BR|STRONG|EM|U|S|A|UL|OL|LI|BLOCKQUOTE)$/.test(element.tagName);
        const href = element.getAttribute('href');
        const safe = href === null || /^(https?:\/\/|mailto:)/i.test(href);
        return known && safe ? [] : [element.outerHTML.slice(0, 200)];
      }),
    );
    expect(foreign).toEqual([]);
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Supprimer le brouillon' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Supprimer le brouillon' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Boîte de réception' })).toBeVisible();
  }
  expect(strangers).toEqual([]);
  expect(dialogs).toBe(0);
});

test('alice sorts her mail: search, folder, batch, undo and keyboard', async ({ page }) => {
  // D'un seul tenant : Stalwart racinise chaque partie d'un mot composé selon la langue du message.
  const marker = `Tri${String(Date.now())}`;
  const folder = `Dossier ${marker}`;
  const subjects = [1, 2, 3].map((n) => `${marker} n${String(n)}`);
  await login(page, ALICE);
  await deposit(
    page,
    marker,
    subjects.map((subject) => ({ subject, html: `<p>Texte de ${subject}</p>` })),
  );
  await page.goto('/mail');
  const folders = page.getByRole('navigation', { name: 'Dossiers' });
  const toggle = page.getByRole('button', { name: 'Dossiers', exact: true });
  const openFolders = async () => {
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // Sur petit écran, un tiroir, resté ouvert après une action dans ses dossiers.
    await expect(folders.or(toggle).filter({ visible: true }).first()).toBeVisible();
    if (!(await folders.isVisible())) await toggle.click();
    await expect(folders).toBeVisible();
  };
  const results = page.getByRole('list', { name: 'Résultats de la recherche' });
  const inFolder = page.getByRole('list', { name: `Messages de « ${folder} »` });
  const row = (n: number) => page.getByRole('link', { name: subjects[n] ?? '' });
  const box = (n: number) =>
    page.getByRole('checkbox', { name: `Sélectionner « ${subjects[n] ?? ''} »` });

  // Un dossier à soi.
  await openFolders();
  await page.getByRole('button', { name: 'Nouveau dossier' }).click();
  const naming = page.getByRole('dialog', { name: 'Nouveau dossier' });
  await naming.getByLabel('Nom').fill(folder);
  await naming.getByRole('button', { name: 'Créer' }).click();
  await expect(folders.getByRole('link', { name: folder })).toBeVisible();
  await page.goto('/mail');

  // Une recherche, dont le texte n'entre pas dans l'adresse. Le serveur range un message un peu après.
  const search = page.getByRole('searchbox', { name: 'Rechercher dans le mail' });
  await expect(async () => {
    await search.fill(marker);
    await page.getByRole('button', { name: 'Actualiser' }).click();
    await expect(results.getByRole('listitem')).toHaveCount(3, { timeout: 3_000 });
  }).toPass();
  expect(page.url()).not.toContain(marker);
  await expectUsableScreen(page);

  // Un lot : deux messages rangés, puis l'annulation, puis de nouveau.
  const moveTwo = async () => {
    await box(0).check();
    await box(1).check();
    await expectUsableScreen(page);
    const bar = page.getByRole('group', { name: 'Actions sur la sélection' });
    const direct = bar.getByRole('button', { name: 'Déplacer', exact: true });
    if (await direct.isVisible()) await direct.click();
    else {
      await bar.getByRole('button', { name: "Plus d'actions" }).click();
      await page.getByRole('menuitem', { name: 'Déplacer', exact: true }).click();
    }
    await page
      .getByRole('dialog', { name: 'Déplacer 2 messages' })
      .getByRole('button', { name: folder })
      .click();
    await expect(page.getByText(`2 messages déplacés vers « ${folder} ».`).first()).toBeVisible();
  };
  await moveTwo();
  await page.getByRole('button', { name: 'Annuler', exact: true }).click();
  await expect(page.getByText('Action annulée.').first()).toBeVisible();
  await moveTwo();
  // Le bandeau reste jusqu'à l'action suivante, et couvre le bas d'un petit écran.
  await page.getByRole('button', { name: 'Fermer la notification' }).click();

  await openFolders();
  await folders.getByRole('link', { name: folder }).click();
  await expect(inFolder.getByRole('listitem')).toHaveCount(2);
  // Lire, suivre, et le filtre des messages suivis.
  await row(0).click();
  await expect(page.getByRole('heading', { level: 1, name: subjects[0] ?? '' })).toBeVisible();
  await expectUsableScreen(page);
  await page.keyboard.press('s');
  await expect(page.getByText('1 message suivi.').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(row(0)).toBeFocused();
  // Fermé, le message n'est plus derrière « Précédent ».
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: subjects[0] ?? '' })).toHaveCount(0);
  await page.goForward();
  await expect(inFolder.getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: 'Suivis', exact: true }).click();
  await expect(inFolder.getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button', { name: 'Tous', exact: true }).click();
  await expect(inFolder.getByRole('listitem')).toHaveCount(2);

  // Les filtres, sans un mot : le suivi de ce dossier, reçu cette semaine ; puis un de moins.
  await page.getByRole('button', { name: 'Filtres', exact: true }).click();
  const filters = page.getByRole('dialog', { name: 'Filtrer la recherche' });
  await filters.getByLabel('Reçu').selectOption({ label: 'Ces 7 derniers jours' });
  await filters.getByLabel('Dossier').selectOption({ label: folder });
  await filters.getByRole('checkbox', { name: 'Suivis' }).check();
  await expectUsableScreen(page);
  await filters.getByRole('button', { name: 'Voir les résultats' }).click();
  await expect(results.getByRole('listitem')).toHaveCount(1);
  await expectUsableScreen(page);
  await page.getByRole('button', { name: 'Retirer le filtre : Suivis' }).click();
  await expect(results.getByRole('listitem')).toHaveCount(2);
  // Changer un filtre n'allonge pas l'historique : « Précédent » revient au dossier.
  await page.goBack();
  await expect(inFolder.getByRole('listitem')).toHaveCount(2);
  await page.goForward();
  await expect(results.getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: 'Tout effacer' }).click();
  await expect(inFolder.getByRole('listitem')).toHaveCount(2);

  // Un dossier plein ne se supprime pas ; vidé au clavier, si.
  const deleteFolder = async () => {
    await openFolders();
    await page.getByRole('button', { name: `Actions pour « ${folder} »` }).click();
    await page.getByRole('menuitem', { name: 'Supprimer le dossier' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Supprimer le dossier' }).click();
  };
  await deleteFolder();
  await expect(page.getByRole('alert')).toContainText('Ce dossier contient encore des messages');
  await page.reload();
  await expect(inFolder.getByRole('listitem')).toHaveCount(2);
  await box(0).focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await expect(page.getByText('2 messages mis à la corbeille.').first()).toBeVisible();
  await expect(page.getByText('Aucun message dans ce dossier.')).toBeVisible();
  // Page courte, barre latérale plus haute que l'écran : elle défile seule.
  const size = page.viewportSize() ?? { width: 1280, height: 720 };
  await page.setViewportSize({ width: 1280, height: 500 });
  await expectUsableScreen(page);
  await page.setViewportSize(size);
  await deleteFolder();
  await expect(page.getByRole('heading', { level: 1, name: 'Boîte de réception' })).toBeVisible();
  await openFolders();
  await expect(folders.getByRole('link', { name: folder })).toHaveCount(0);
});

test('alice reads an exchange, files it as a whole, and can go back to one row per message', async ({
  page,
}) => {
  const subject = `Terrasse ${String(Date.now())}`;
  const thread = randomUUID();
  await login(page, ALICE);
  await deposit(
    page,
    subject,
    ['Paul Martin <paul@autre.test>', 'Léa <lea@autre.test>', 'Paul Martin <paul@autre.test>'].map(
      (from, n) => ({ from, thread, subject, html: `<p>Réponse n° ${String(n + 1)}</p>` }),
    ),
  );
  await page.goto('/mail');
  const inbox = page.getByRole('list', { name: 'Messages de « Boîte de réception »' });
  const rows = inbox.getByRole('link', { name: subject });
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Paul, Léa');
  await expect(rows).toContainText('3 messages');
  await expectUsableScreen(page);

  // Tout est non lu, donc déplié ; replié, un message n'a plus de cadre.
  await rows.click();
  await expect(page.getByRole('heading', { level: 1, name: subject })).toBeVisible();
  const lines = pane(page).getByRole('list', { name: 'Messages de la conversation' });
  await expect(lines.locator('[data-message]')).toHaveCount(3);
  await expect(page.locator(FRAME)).toHaveCount(3);
  await expect(page.locator(FRAME).last().contentFrame().getByText('Réponse n° 3')).toBeVisible();
  // Chacun garde son avertissement.
  await expect(lines.getByRole('alert')).toHaveCount(3);
  await lines
    .getByRole('button', { name: /Paul Martin/ })
    .first()
    .click();
  await expect(page.locator(FRAME)).toHaveCount(2);
  await expectUsableScreen(page);

  await pane(page).getByRole('button', { name: 'Archiver', exact: true }).click();
  await expect(page.getByText('3 messages déplacés vers « Archives ».').first()).toBeVisible();
  await expect(rows).toHaveCount(0);
  await page.getByRole('button', { name: 'Annuler', exact: true }).click();
  await expect(page.getByText('Action annulée.').first()).toBeVisible();

  await page.goto('/mail');
  await expect(rows).toHaveCount(1);
  await page.getByRole('button', { name: 'Affichage de la liste' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Regrouper les conversations' }).click();
  await expect(rows).toHaveCount(3);
  await page.reload();
  await expect(rows).toHaveCount(3);
  await page.getByRole('button', { name: 'Affichage de la liste' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Regrouper les conversations' }).click();
  await expect(rows).toHaveCount(1);
  await page.getByRole('checkbox', { name: `Sélectionner « ${subject} »` }).check();
  await page.keyboard.press('Delete');
  await expect(page.getByText('3 messages mis à la corbeille.').first()).toBeVisible();
});

test('alice adds an address, writes from it, forwards it to bob, then stops and retires it', async ({
  page,
  browser,
}, info) => {
  // Deux comptes et trois messages livrés.
  test.setTimeout(180_000);
  // Un nom par projet, repris à chaque passage : le nombre d'adresses gardées par personne est limité.
  const address = `e2e-${info.project.name}@newgate.localhost`;
  const stamp = `${info.project.name} ${String(Date.now())}`;
  const row = page.locator(`[data-address="${address}"]`);
  const dialog = page.getByRole('dialog');
  const openAddresses = async () => {
    await page.goto('/mail/addresses');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Adresses et redirections' }),
    ).toBeVisible();
    await expect(page.locator('[data-address="alice@newgate.localhost"]')).toBeVisible();
  };
  const retire = async () => {
    await page.getByRole('button', { name: `Retirer ${address}` }).click();
    await dialog.getByRole('button', { name: 'Retirer' }).click();
    await expect(row).toContainText('Retirée');
  };

  await login(page, ALICE);
  await openApp(page, 'Mail');
  await expect(page.getByRole('heading', { level: 1, name: 'Boîte de réception' })).toBeVisible();
  const folders = page.getByRole('button', { name: 'Dossiers', exact: true });
  if (await folders.isVisible()) await folders.click();
  await page.getByRole('link', { name: 'Adresses et redirections' }).click();
  await openAddresses();
  // Reste d'un passage interrompu.
  if (await page.getByRole('button', { name: `Retirer ${address}` }).isVisible()) await retire();
  await expectUsableScreen(page);

  await page.getByRole('button', { name: 'Ajouter une adresse' }).click();
  await expectUsableScreen(page);
  await dialog.getByLabel("Nom de l'adresse").fill(address.split('@')[0] ?? '');
  await dialog.getByRole('button', { name: 'Ajouter', exact: true }).click();
  await expect(row).toContainText('Aucune redirection');

  // Sa signature, mise en forme, part avec le message.
  await page.getByRole('button', { name: `Signature de ${address}` }).click();
  const signature = dialog.getByRole('textbox', { name: 'Texte de la signature' });
  await signature.fill('Les essais');
  await expectUsableScreen(page);
  await dialog.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(dialog).toHaveCount(0);

  const written = `Depuis ma nouvelle adresse ${stamp}`;
  await sendMail(page, { from: address, to: 'bob@newgate.localhost', subject: written });
  const bobContext = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'fr-FR' });
  const bob = await bobContext.newPage();
  await login(bob, BOB);
  await awaitMessage(bob, written);
  await expect(pane(bob).getByText(`<${address}>`)).toBeVisible();
  await expect(pane(bob).getByText('Les essais')).toBeVisible();

  await openAddresses();
  await page.getByRole('button', { name: `Rediriger ${address}` }).click();
  await dialog.getByLabel('Vers quelle adresse ?').fill('bob@newgate.localhost');
  await expectUsableScreen(page);
  await dialog.getByRole('button', { name: 'Envoyer le code' }).click();
  await expect(dialog.getByLabel('Code reçu')).toBeVisible();
  await expect(row).toContainText('En attente du code');

  await awaitMessage(bob, 'NewGate : confirmer une redirection');
  await expect(pane(bob).getByText(`${address} demande à faire suivre`)).toBeVisible();
  await expect(pane(bob).getByText('<noreply@newgate.localhost>')).toBeVisible();
  const code = / : (\d{8})\b/.exec(await pane(bob).innerText())?.[1] ?? '';
  expect(code).toMatch(/^\d{8}$/);
  // Le code suivant ne doit pas être cherché dans ce message-ci.
  await trashOpened(bob);

  await dialog.getByLabel('Code reçu').fill(code);
  await dialog.getByRole('button', { name: 'Confirmer' }).click();
  await expect(row).toContainText('Redirigée vers bob@newgate.localhost');
  await expectUsableScreen(page);
  await page.goto('/mail');
  await expect(
    page.getByText(`${address} est redirigée vers bob@newgate.localhost.`),
  ).toBeVisible();
  await expectUsableScreen(page);

  const forwarded = `À faire suivre ${stamp}`;
  await sendMail(page, { to: address, subject: forwarded });
  await awaitMessage(bob, forwarded);
  await expect(pane(bob).getByText('<alice@newgate.localhost>')).toBeVisible();
  await bobContext.close();

  await openAddresses();
  await page.getByRole('button', { name: `Arrêter la redirection de ${address}` }).click();
  await dialog.getByRole('button', { name: 'Arrêter' }).click();
  await expect(row).toContainText('Aucune redirection');
  await retire();
  await expect(page.getByRole('button', { name: `Reprendre ${address}` })).toBeVisible();
});

test('bob is away: alice gets his answer, then he stops it', async ({ page, browser }, info) => {
  // Deux comptes et une réponse livrée.
  test.setTimeout(120_000);
  const subject = `Absent ${info.project.name} ${String(Date.now())}`;
  const bobContext = await browser.newContext({
    ignoreHTTPSErrors: true,
    locale: 'fr-FR',
    viewport: page.viewportSize(),
  });
  const bob = await bobContext.newPage();
  await login(bob, BOB);
  await openApp(bob, 'Mail');
  await expect(bob.getByRole('heading', { level: 1, name: 'Boîte de réception' })).toBeVisible();
  const banner = bob.getByText(/Votre réponse d'absence est active/);
  const stop = bob.getByRole('button', { name: "Arrêter la réponse d'absence" });

  const folders = bob.getByRole('button', { name: 'Dossiers', exact: true });
  if (await folders.isVisible()) await folders.click();
  await bob.getByRole('button', { name: "Réponse d'absence", exact: true }).click();
  const dialog = bob.getByRole('dialog', { name: "Réponse d'absence" });
  await dialog.getByLabel('Objet').fill(subject);
  await dialog.getByLabel('Texte').fill('De retour lundi.\nBob');
  await expectUsableScreen(bob);
  await dialog.getByRole('button', { name: "Voir l'aperçu" }).click();
  await expect(dialog.getByText('De retour lundi.')).toBeVisible();
  await expectUsableScreen(bob);
  // « Enregistrer » si un passage interrompu l'a laissée active.
  await dialog.getByRole('button', { name: /^(Activer|Enregistrer)$/ }).click();
  await expect(dialog).toHaveCount(0);
  await bob.goto('/mail');
  await expect(banner).toBeVisible();
  await expectUsableScreen(bob);

  await login(page, ALICE);
  await sendMail(page, { to: 'bob@newgate.localhost', subject: `Question ${subject}` });
  await awaitMessage(page, subject);
  await expect(pane(page).getByText('De retour lundi.')).toBeVisible();
  await expect(pane(page).getByText('<bob@newgate.localhost>')).toBeVisible();
  await trashOpened(page);

  await stop.click();
  await expect(banner).toHaveCount(0);
  await bobContext.close();
});

test.describe('in Paris', () => {
  // L'invitation est à 14 h à Paris ; la CI est à l'heure universelle.
  test.use({ timezoneId: 'Europe/Paris' });

  test('bob accepts an invitation, finds it in his calendar, then changes his mind; alice reads both answers', async ({
    page,
    browser,
  }, info) => {
    test.setTimeout(180_000);
    const title = `Chantier ${info.project.name} ${String(Date.now())}`;
    const ics = [
      'BEGIN:VCALENDAR',
      'PRODID:-//Google Inc//Google Calendar 70.9054//EN',
      'VERSION:2.0',
      'METHOD:REQUEST',
      'BEGIN:VEVENT',
      // Mardi 9 février 2027, 14 h à Paris.
      'DTSTART:20270209T130000Z',
      'DTEND:20270209T140000Z',
      'DTSTAMP:20270104T091500Z',
      'ORGANIZER;CN=Alice Acme:mailto:alice@newgate.localhost',
      `UID:${randomUUID()}@autre.test`,
      'ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Bob:mailto:bob@newgate.localhost',
      'LOCATION:Mairie\\, salle 2',
      'SEQUENCE:0',
      `SUMMARY:${title}`,
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');

    // Bob est l'invité : les parcours d'Alice approchent déjà sa limite de 10 mots de passe par heure.
    await login(page, BOB);
    await deposit(
      page,
      `Invitation ${title}`,
      [{ subject: `Invitation : ${title}`, html: '<p>Venez</p>', ics }],
      'bob@newgate.localhost',
    );
    await openMessage(page, `Invitation : ${title}`);
    const card = page.getByRole('region', { name: title, exact: true });
    await expect(card.getByText('mardi 9 février 2027')).toBeVisible();
    await expect(card.getByText('Mairie, salle 2')).toBeVisible();
    // L'expéditeur du message n'est pas l'organisateur.
    await expect(card.getByText(/Ce message vient de x@autre\.test/)).toBeVisible();
    await expect(card.getByText(/Une réponse partira à alice@newgate\.localhost/)).toBeVisible();
    await expectUsableScreen(page);
    await card.getByRole('button', { name: 'Accepter' }).click();
    await expect(card.getByText('Vous avez accepté.')).toBeVisible();
    await expect(card.getByText('Dans votre agenda.')).toBeVisible();
    await expectUsableScreen(page);

    const chip = page.getByRole('button', { name: new RegExp(title) });
    await page.goto('/calendar?view=day&date=2027-02-09');
    await expect(chip).toContainText('14:00 – 15:00');

    // La réponse gardée sur le message, puis l'autre.
    await openMessage(page, `Invitation : ${title}`);
    await expect(card.getByRole('button', { name: 'Accepter' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await card.getByRole('button', { name: 'Refuser' }).click();
    await expect(card.getByText('Vous avez refusé.')).toBeVisible();
    await trashOpened(page);
    await page.goto('/calendar?view=day&date=2027-02-09');
    await expect(page.getByRole('button', { name: 'Nouvel événement' })).toBeVisible();
    await expect(page.getByRole('status')).toHaveCount(0);
    await expect(chip).toHaveCount(0);

    const aliceContext = await browser.newContext({
      ignoreHTTPSErrors: true,
      locale: 'fr-FR',
      viewport: page.viewportSize(),
    });
    const alice = await aliceContext.newPage();
    await login(alice, ALICE);
    for (const [subject, words] of [
      [
        `Accepté : ${title}`,
        /Bob Globex \(bob@newgate\.localhost\).? a accepté cette invitation\./,
      ],
      [`Refusé : ${title}`, /Bob Globex \(bob@newgate\.localhost\).? a refusé cette invitation\./],
    ] as const) {
      await awaitMessage(alice, subject);
      await expect(alice.getByRole('region', { name: title, exact: true })).toContainText(words);
      await expectUsableScreen(alice);
      await trashOpened(alice);
    }
    await aliceContext.close();
  });
});

test('alice imports a file, finds a message in its folder, then cancels the import', async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  const stamp = `${info.project.name}-${String(Date.now())}`;
  const mail = (n: number, labels: string, body: string) =>
    [
      `From ${String(n)}@xxx Thu Dec 24 09:0${String(n)}:00 +0000 2020`,
      `X-Gmail-Labels: ${labels}`,
      'From: Bob Globex <bob@autre.test>',
      'To: Alice Acme <alice@newgate.localhost>',
      `Subject: Import ${String(n)} ${stamp}`,
      `Message-ID: <${randomUUID()}@autre.test>`,
      'Date: Thu, 24 Dec 2020 09:00:00 +0000',
      '',
      body,
      '',
      '',
    ].join('\n');
  // 3 Mo : le corps passe par tous les relais, au-delà des limites des requêtes ordinaires.
  const heavy = `${'Une ligne de texte ordinaire.'.repeat(2)}\n`.repeat(50_000);
  const file = {
    name: 'Tous les messages.mbox',
    mimeType: 'application/mbox',
    buffer: Buffer.from(
      mail(1, `Archived,e2e-${stamp}/Clients`, 'Bonjour') +
        mail(2, `Unread,e2e-${stamp}/Clients`, heavy) +
        mail(3, 'Spam', 'Rien'),
    ),
  };
  const heading = (name: string | RegExp) => page.getByRole('heading', { name });

  await login(page, ALICE);
  await page.goto('/mail/import');
  await expect(heading('Importer des messages')).toBeVisible();
  // Reste d'un passage interrompu : un seul import est ouvert à la fois.
  await expect(page.getByLabel('Fichier à importer')).toBeVisible();
  await page.waitForLoadState('networkidle');
  for (const name of [/^Terminer l'import/, /^Reprendre l'annulation/]) {
    const left = page.getByRole('button', { name });
    if (await left.first().isVisible()) {
      await left.first().click();
      await expect(left).toHaveCount(0, { timeout: 60_000 });
    }
  }
  await expectUsableScreen(page);

  await page.getByLabel('Fichier à importer').setInputFiles(file);
  await expect(heading('3 messages trouvés')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /^Spam/ })).not.toBeChecked();
  await page.getByRole('checkbox', { name: /^Spam/ }).check();
  await expect(page.getByText(/effacés 30 jours après l'import/)).toBeVisible();
  await expectUsableScreen(page);
  await page.getByRole('checkbox', { name: /^Spam/ }).uncheck();
  await page.getByRole('button', { name: 'Importer', exact: true }).click();
  await expect(heading('Import terminé')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('2 importés').first()).toBeVisible();
  await expectUsableScreen(page);

  const openFolders = async () => {
    const toggle = page.getByRole('button', { name: 'Dossiers', exact: true });
    if (await toggle.isVisible()) await toggle.click();
  };
  const nav = page.getByRole('navigation', { name: 'Dossiers' });
  await openFolders();
  await nav.getByRole('link', { name: new RegExp(`^e2e-${stamp} / Clients`) }).click();
  await page.getByRole('link', { name: `Import 1 ${stamp}` }).click();
  await expect(
    pane(page)
      .getByText(/24 déc(embre|\.) 2020/)
      .first(),
  ).toBeVisible();

  await page.goto('/mail/import');
  await page
    .getByRole('button', { name: /^Annuler cet import/ })
    .first()
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Retirer les messages' }).click();
  await expect(page.getByText('Annulé', { exact: true }).first()).toBeVisible({ timeout: 60_000 });

  // Les dossiers créés sont vides : ils se suppriment, le plus profond d'abord.
  for (const name of [`e2e-${stamp} / Clients`, `e2e-${stamp}`]) {
    await page.goto('/mail');
    await expect(heading('Boîte de réception')).toBeVisible();
    await openFolders();
    await nav.getByRole('button', { name: `Actions pour « ${name} »` }).click();
    await page.getByRole('menuitem', { name: 'Supprimer le dossier' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Supprimer le dossier' }).click();
    await expect(nav.getByRole('button', { name: `Actions pour « ${name} »` })).toHaveCount(0);
  }
});
