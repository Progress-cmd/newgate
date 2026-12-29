// Routes des contacts de bout en bout (D-58, D-64) : création, recherche, correctif, import, et
// isolation : Bob (autre tenant) et Carol (même tenant) reçoivent 404 partout.
import { parseTenantId } from '@newgate/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Groupware, startGroupware, type Who } from './groupware.ts';

let g: Groupware;
let alice: Who;
let bob: Who;
let carol: Who;

beforeAll(async () => {
  g = await startGroupware(['tenancy', 'identity', 'mail', 'contacts']);
  alice = g.person(g.tenants.acme, 'alice@acme.test');
  carol = g.person(g.tenants.acme, 'carol@acme.test');
  bob = g.person(g.tenants.globex, 'bob@globex.test');
}, 300_000);

afterAll(async () => {
  await g.close();
});

const helene = {
  name: { given: 'Hélène', family: 'Durand' },
  emails: [{ type: 'work', value: 'helene@example.org' }],
  phones: [{ type: 'mobile', value: '+33 6 12 34 56 78' }],
};

async function sendVcf(who: Who, body: string, type = 'text/vcard') {
  const res = await g.app.inject({
    method: 'POST',
    url: '/api/v1/contacts/imports',
    headers: { authorization: `Bearer ${await g.token(who)}`, 'content-type': type },
    payload: body,
  });
  return {
    status: res.statusCode,
    json: res.headers['content-type']?.toString().includes('json')
      ? (JSON.parse(res.body) as Record<string, unknown>)
      : {},
  };
}

describe('contacts routes', () => {
  it('creates, finds, patches and deletes a contact', async () => {
    const books = await g.call(alice, 'GET', '/contacts/address-books');
    expect(books.json.items).toEqual([
      expect.objectContaining({ name: 'Contacts', isDefault: true }),
    ]);

    const created = await g.call(alice, 'POST', '/contacts', { json: helene });
    expect(created.status).toBe(201);
    const id = created.json.id as string;
    expect(created.json).toMatchObject({
      name: { given: 'Hélène', family: 'Durand', full: 'Hélène Durand' },
      phones: [{ type: 'mobile', value: '+33 6 12 34 56 78' }],
    });

    const found = await g.call(alice, 'GET', '/contacts?query=helene%20dur&limit=10');
    const { version, ...shown } = created.json;
    expect(version).toEqual(expect.any(String));
    expect(found.json).toEqual({ items: [shown], next: null });

    const patched = await g.call(alice, 'PATCH', `/contacts/${id}`, {
      json: { organization: 'Mairie de Lyon' },
    });
    expect(patched.json.organization).toBe('Mairie de Lyon');
    const late = await g.call(alice, 'PATCH', `/contacts/${id}`, { json: { note: 'x', version } });
    expect([late.status, late.json.type]).toEqual([409, '/problems/contact-changed']);
    expect((await g.call(alice, 'GET', `/contacts/${id}`)).json).toEqual(patched.json);

    expect((await g.call(alice, 'DELETE', `/contacts/${id}`)).status).toBe(204);
    expect((await g.call(alice, 'GET', `/contacts/${id}`)).status).toBe(404);
  });

  it('serves a photo as data, and refuses what is not one', async () => {
    const created = await g.call(alice, 'POST', '/contacts', { json: helene });
    const id = created.json.id as string;
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const send = async (who: Who, body: Buffer, type: string) => {
      const res = await g.app.inject({
        method: 'PUT',
        url: `/api/v1/contacts/${id}/photo`,
        headers: { authorization: `Bearer ${await g.token(who)}`, 'content-type': type },
        payload: body,
      });
      return { status: res.statusCode, json: JSON.parse(res.body) as Record<string, unknown> };
    };
    const put = await send(alice, jpeg, 'image/jpeg');
    expect(put.status).toBe(200);
    expect(put.json.photo).toEqual(expect.any(String));
    expect((await g.call(alice, 'GET', `/contacts/${id}/photo`)).json).toEqual({
      url: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
    });
    expect((await send(alice, Buffer.from('<svg/>'), 'image/png')).json.type).toBe(
      '/problems/unreadable-photo',
    );
    expect((await send(alice, Buffer.from('<svg/>'), 'image/svg+xml')).status).toBe(415);
    const big = await send(alice, Buffer.alloc(300 * 1024, jpeg), 'image/jpeg');
    expect(big.status).toBe(413);
    for (const who of [bob, carol]) {
      expect((await g.call(who, 'GET', `/contacts/${id}/photo`)).status).toBe(404);
      expect((await g.call(who, 'DELETE', `/contacts/${id}/photo`)).status).toBe(404);
      expect((await send(who, jpeg, 'image/jpeg')).status).toBe(404);
    }
    const removed = await g.call(alice, 'DELETE', `/contacts/${id}/photo`);
    expect([removed.status, removed.json.photo]).toEqual([200, undefined]);
    await g.call(alice, 'DELETE', `/contacts/${id}`);
  });

  it('refuses a contact without a name, a bad cursor and an unknown address book', async () => {
    expect(
      (await g.call(alice, 'POST', '/contacts', { json: { name: {}, emails: [], phones: [] } }))
        .status,
    ).toBe(400);
    const cursor = await g.call(alice, 'GET', '/contacts?cursor=zzzz');
    expect([cursor.status, cursor.json.type]).toEqual([400, '/problems/invalid-cursor']);
    expect(
      (await g.call(alice, 'POST', '/contacts', { json: { ...helene, addressBookId: 'zz' } }))
        .status,
    ).toBe(404);
  });

  it('imports a vCard file, and refuses other types and unreadable files', async () => {
    const dora = g.person(g.tenants.acme, 'dora@acme.test');
    const vcf =
      'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:route-1\r\nN:Zola;Émile;;;\r\nFN:Émile Zola\r\nEND:VCARD\r\n';
    expect(await sendVcf(dora, vcf)).toEqual({
      status: 200,
      json: { created: 1, skipped: 0, failed: [] },
    });
    expect((await sendVcf(dora, vcf, 'text/x-vcard')).json).toEqual({
      created: 0,
      skipped: 1,
      failed: [],
    });
    // vCard 3.0 d'anciens clients : type MIME de la RFC 2425.
    expect((await sendVcf(dora, vcf, 'text/directory')).json).toEqual({
      created: 0,
      skipped: 1,
      failed: [],
    });
    expect((await sendVcf(dora, 'not a vcard')).json.type).toBe('/problems/malformed-file');
    expect((await sendVcf(dora, 'PK\u0003\u0004', 'application/zip')).status).toBe(415);
  });

  it('lists, fills, renames and removes a group, each person seeing only their own', async () => {
    const created = await g.call(carol, 'POST', '/contacts', {
      json: { ...helene, groups: ['Famille'] },
    });
    const id = created.json.id as string;
    expect(created.json.groups).toEqual(['Famille']);
    const members = await g.call(carol, 'POST', '/contact-groups/members', {
      json: { name: 'Chorale', contactIds: [id], member: true },
    });
    expect([members.status, members.json]).toEqual([200, { changed: 1 }]);
    const renamed = await g.call(carol, 'PATCH', '/contact-groups', {
      json: { name: 'Famille', newName: 'Proches' },
    });
    expect([renamed.status, renamed.json]).toEqual([200, { changed: 1 }]);
    expect((await g.call(carol, 'GET', '/contact-groups')).json).toEqual({
      items: [
        { name: 'Chorale', count: 1 },
        { name: 'Proches', count: 1 },
      ],
    });
    const listed = await g.call(carol, 'GET', '/contacts?group=Proches');
    expect((listed.json.items as { id: string }[]).map((c) => c.id)).toEqual([id]);
    for (const who of [alice, bob]) {
      expect((await g.call(who, 'GET', '/contact-groups')).json).toEqual({ items: [] });
      const stolen = await g.call(who, 'POST', '/contact-groups/members', {
        json: { name: 'Pris', contactIds: [id], member: true },
      });
      expect(stolen.json).toEqual({ changed: 0 });
      expect((await g.call(who, 'DELETE', '/contact-groups?name=Proches')).status).toBe(404);
    }
    expect((await g.call(carol, 'DELETE', '/contact-groups?name=Proches')).status).toBe(204);
    expect((await g.call(carol, 'GET', `/contacts/${id}`)).json.groups).toEqual(['Chorale']);
    for (const json of [
      { name: '', contactIds: [id], member: true },
      { name: 'X', contactIds: [], member: true },
      { name: 'a\nb', contactIds: [id], member: true },
    ]) {
      expect((await g.call(carol, 'POST', '/contact-groups/members', { json })).status).toBe(400);
    }
    await g.call(carol, 'DELETE', `/contacts/${id}`);
  });

  it('finds, previews and merges duplicates, never with a card of someone else', async () => {
    const one = await g.call(carol, 'POST', '/contacts', { json: helene });
    const two = await g.call(carol, 'POST', '/contacts', {
      json: { ...helene, phones: [], organization: 'Mairie' },
    });
    const contactIds = [one.json.id as string, two.json.id as string];
    const found = await g.call(carol, 'GET', '/contact-duplicates');
    expect(found.json).toMatchObject({ total: 1, items: [{ reasons: ['email', 'name'] }] });
    const preview = await g.call(carol, 'POST', '/contact-merges/preview', {
      json: { contactIds },
    });
    expect(preview.json).toMatchObject({ contact: { organization: 'Mairie' }, dropped: [] });
    const version = preview.json.version as string;

    for (const who of [alice, bob]) {
      const mine = await g.call(who, 'POST', '/contacts', { json: { name: { full: 'À moi' } } });
      const mixed = [mine.json.id as string, contactIds[0] ?? ''];
      // Un identifiant ne vaut que dans son propre carnet : au pire, il y désigne une autre fiche.
      if (mixed[0] !== mixed[1]) {
        const stolen = await g.call(who, 'POST', '/contact-merges/preview', {
          json: { contactIds: mixed },
        });
        expect(JSON.stringify(stolen.json)).not.toContain('Mairie');
      }
      await g.call(who, 'DELETE', `/contacts/${mine.json.id as string}`);
    }

    const late = await g.call(carol, 'POST', '/contact-merges', {
      json: { contactIds, version: 'autre' },
    });
    expect([late.status, late.json.type]).toEqual([409, '/problems/contact-changed']);
    for (const ids of [[contactIds[0]], [contactIds[0], contactIds[0]]]) {
      const bad = await g.call(carol, 'POST', '/contact-merges', {
        json: { contactIds: ids, version },
      });
      expect(bad.status).toBe(400);
    }
    const merged = await g.call(carol, 'POST', '/contact-merges', {
      json: { contactIds, version },
    });
    expect([merged.status, merged.json.id]).toEqual([200, contactIds[0]]);
    expect((await g.call(carol, 'GET', `/contacts/${contactIds[1] ?? ''}`)).status).toBe(404);
    await g.call(carol, 'DELETE', `/contacts/${contactIds[0] ?? ''}`);
  });

  it('gives the birthdays of one’s own contacts only, and nothing else of the card', async () => {
    const { json } = await g.call(carol, 'POST', '/contacts', {
      json: { ...helene, birthday: '1985-04-12' },
    });
    expect((await g.call(carol, 'GET', '/contact-birthdays')).json).toEqual({
      items: [{ contactId: json.id, name: 'Hélène Durand', birthday: '1985-04-12' }],
    });
    for (const other of [alice, bob]) {
      expect((await g.call(other, 'GET', '/contact-birthdays')).json).toEqual({ items: [] });
    }
    await g.call(carol, 'DELETE', `/contacts/${json.id as string}`);
  });

  it('answers 404 to Bob and Carol on every route for a contact of Alice', async () => {
    const created = await g.call(alice, 'POST', '/contacts', { json: helene });
    const id = created.json.id as string;
    for (const other of [bob, carol]) {
      for (const [method, json] of [
        ['GET', undefined],
        ['PATCH', { note: 'volé' }],
        ['DELETE', undefined],
      ] as const) {
        const res = await g.call(other, method, `/contacts/${id}`, json ? { json } : {});
        expect(res.status, `${other.email} ${method}`).toBe(404);
      }
      expect((await g.call(other, 'GET', '/contacts?query=helene')).json.items).toEqual([]);
    }
    expect((await g.call(alice, 'GET', `/contacts/${id}`)).status).toBe(200);
  });

  it('refuses every route without a token and logs no contact data', async () => {
    for (const [method, url] of [
      ['GET', '/contacts/address-books'],
      ['GET', '/contacts'],
      ['GET', '/contacts/b'],
      ['POST', '/contacts'],
      ['PATCH', '/contacts/b'],
      ['DELETE', '/contacts/b'],
      ['POST', '/contacts/imports'],
      ['GET', '/contact-groups'],
      ['PATCH', '/contact-groups'],
      ['DELETE', '/contact-groups'],
      ['POST', '/contact-groups/members'],
      ['GET', '/contact-duplicates'],
      ['GET', '/contact-birthdays'],
      ['POST', '/contact-merges/preview'],
      ['POST', '/contact-merges'],
    ] as const) {
      expect((await g.call(null, method, url)).status).toBe(401);
    }
    const secret = 'Personne confidentielle 9c2e';
    await g.call(alice, 'POST', '/contacts', {
      json: { name: { full: secret }, emails: [], phones: [] },
    });
    // Une recherche porte un nom, un numéro ou une adresse : la chaîne de requête n'est pas journalisée.
    const searched = 'RechercheConfidentielle7f1d';
    await g.call(alice, 'GET', `/contacts?query=${searched}`);
    expect(g.logLines.join('\n')).not.toContain(secret);
    expect(g.logLines.join('\n')).not.toContain(searched);
  });
});

it('answers 507 when the mailbox is full, contacts included (D-120)', async () => {
  const tenant = parseTenantId(g.tenants.globex);
  await g.modules.tenancy?.setEntitlementOverrides(tenant, { mailboxGb: 0 });
  const full = g.person(g.tenants.globex, 'plein@globex.test');
  const { status, json } = await g.call(full, 'POST', '/contacts', { json: helene });
  await g.modules.tenancy?.setEntitlementOverrides(tenant, {});
  expect([status, json.type]).toEqual([507, '/problems/mailbox-full']);
});
