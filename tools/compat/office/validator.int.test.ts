// Hôte WOPI contre le validateur de Microsoft, catégories WopiCore et OfficeOnline (D-86).
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ROOT } from '../../devstack/dev-env.ts';
import { type OfficeCore, startOfficeCore } from './core.ts';
import { buildValidator, runValidator, VALIDATOR_WOPI_URL } from './validator.ts';

const keyPair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const current = keyPair();
const old = keyPair();

/** Découverte que publierait un éditeur signant avec ces clés, et ouvrant les fichiers du validateur. */
function discovery(): string {
  const attributes = (prefix: string, key: KeyObject) => {
    const { n = '', e = '' } = key.export({ format: 'jwk' });
    const base64 = (value: string) => Buffer.from(value, 'base64url').toString('base64');
    return `${prefix}modulus="${base64(n)}" ${prefix}exponent="${base64(e)}"`;
  };
  return `<wopi-discovery><net-zone name="external-http"><app name="test">
    <action name="edit" ext="wopitest" urlsrc="http://editor.test/browser/0123456789/cool.html?"/>
    </app></net-zone>
    <proof-key ${attributes('', current.publicKey)} ${attributes('old', old.publicKey)}/>
    </wopi-discovery>`;
}

const DOC = join(ROOT, 'docs', 'compat', 'office.md');

/** Lignes `| groupe | passés | ignorés | raison |` du document, sous la même forme que le résultat. */
function documented(): Record<string, number> {
  const counts: Record<string, number> = {};
  const row = /^\| `(\w+)` +\| +(\d+) +\| +(\d+) +\|(.*)\|$/gm;
  for (const [, group = '', passed, skipped, reason = ''] of readFileSync(DOC, 'utf8').matchAll(
    row,
  )) {
    if (Number(passed) > 0) counts[`${group} Pass`] = Number(passed);
    if (Number(skipped) === 0) continue;
    if (reason.trim() === '') throw new Error(`${group} : raison absente de docs/compat/office.md`);
    counts[`${group} Skipped`] = Number(skipped);
  }
  return counts;
}

let editor: Server;
let core: OfficeCore | undefined;

beforeAll(async () => {
  editor = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/xml' }).end(discovery());
  });
  await new Promise<void>((resolve) => editor.listen(0, '127.0.0.1', resolve));
  const { port } = editor.address() as AddressInfo;
  core = await startOfficeCore({
    wopiUrl: VALIDATOR_WOPI_URL,
    editorUrl: `http://127.0.0.1:${String(port)}`,
    // Le validateur exige cette extension ; ses contenus ne sont pas tous des archives ZIP.
    officeFormats: new Map([['wopitest', { zip: false }]]),
  });
});

afterAll(async () => {
  await core?.close();
  await new Promise((resolve) => editor.close(resolve));
});

it('passes the WopiCore and OfficeOnline tests of the Microsoft WOPI validator', async () => {
  if (core === undefined) throw new Error('core absent');
  const image = buildValidator();
  const session = await core.openFile('test.wopitest', Buffer.from('contenu de départ'));
  const pem = (key: KeyObject) => key.export({ type: 'pkcs8', format: 'pem' }).toString();
  const results = await runValidator({
    image,
    coreUrl: core.url,
    wopiSrc: `${VALIDATOR_WOPI_URL}/wopi/files/${session.nodeId}`,
    token: session.accessToken,
    tokenTtl: session.accessTokenTtl,
    key: pem(current.privateKey),
    oldKey: pem(old.privateKey),
  });
  for (const r of results) {
    if (r.status === 'Pass') continue;
    console.log(`${r.status} ${r.group} ${r.name} : ${r.message} ${r.errors.join(' ; ')}`);
  }
  expect(results.filter((r) => r.status === 'Fail')).toEqual([]);
  // Rien d'ignoré en silence : le document dit combien de cas passent ou sont ignorés, et pourquoi.
  const obtained: Record<string, number> = {};
  for (const { group, status } of results) {
    const key = `${group} ${status}`;
    obtained[key] = (obtained[key] ?? 0) + 1;
  }
  expect(obtained).toEqual(documented());
}, 900_000);
