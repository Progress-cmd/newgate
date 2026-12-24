// Fil séparé : pose ou retire un mot de passe (D-115). Il ne reçoit que le document et le mot de passe ; aucun accès au
// réseau, à la base ni au stockage.
import { parentPort } from 'node:worker_threads';
import { PDFDocument, PDFInvalidObject, PDFName, PDFRef, PDFStream } from '@cantoo/pdf-lib';
import officeCrypto from 'officecrypto-tool';
import { hasZipSignature } from '../domain/office.ts';
import { createLockFinder } from '../domain/protection.ts';
import type { CipherAnswer, CipherFailure, CipherOrder } from './document-cipher.ts';

const port = parentPort;
if (port === null) throw new Error('à lancer dans un fil séparé');

class Refused extends Error {
  readonly reason: CipherFailure;

  constructor(reason: CipherFailure) {
    super(reason);
    this.reason = reason;
  }
}

/** Le même mot de passe s'écrit de deux façons selon le clavier (`é` composé ou non). */
const spellings = (password: string) => [...new Set([password, password.normalize('NFC')])];

/**
 * Ouvre un PDF. Un objet illisible le fait refuser : il serait recopié tel quel, donc en clair. Sauf la table de fin
 * (`/XRef`), jamais chiffrée, que la bibliothèque déchiffre à tort. Elle et les paquets d'objets (`/ObjStm`), déjà
 * dépliés, sont récrits à l'enregistrement : les garder doublerait le fichier.
 */
async function openPdf(bytes: Uint8Array, password?: string): Promise<PDFDocument> {
  const document = await PDFDocument.load(bytes, {
    updateMetadata: false,
    preserveXFA: true,
    ...(password === undefined ? {} : { password }),
  });
  for (const [ref, object] of document.context.enumerateIndirectObjects()) {
    if (object instanceof PDFInvalidObject) {
      const raw = new Uint8Array(object.sizeInBytes());
      object.copyBytesInto(raw, 0);
      const table = Buffer.from(raw).toString('latin1');
      if (!/\/Type\s*\/XRef\b/.test(table)) throw new Refused('broken-document');
      // Elle seule dit où sont le titre et l'auteur.
      const info = /\/Info\s+(\d+)\s+(\d+)\s+R\b/.exec(table);
      if (info !== null) {
        document.context.trailerInfo.Info = PDFRef.of(Number(info[1]), Number(info[2]));
      }
      document.context.delete(ref);
    } else if (object instanceof PDFStream) {
      const type = object.dict.get(PDFName.of('Type'));
      if (type === PDFName.of('XRef') || type === PDFName.of('ObjStm'))
        document.context.delete(ref);
    }
  }
  return document;
}

async function pdf({ action, password }: CipherOrder, bytes: Buffer): Promise<Uint8Array> {
  if (bytes.includes('/ByteRange')) throw new Refused('signed-document');
  if (action === 'protect') {
    const secret = password.normalize('NFC');
    const document = await openPdf(bytes);
    const pages = document.getPageCount();
    document.encrypt({ userPassword: secret, ownerPassword: secret, algorithm: 'AES-256' });
    const result = await document.save();
    // Relu avant d'être rangé : fermé sans le mot de passe, entier avec.
    if (!isLocked(result)) throw new Error('PDF resté ouvert');
    if ((await openPdf(result, secret)).getPageCount() !== pages) throw new Error('PDF incomplet');
    return result;
  }
  for (const secret of spellings(password)) {
    let document;
    try {
      document = await openPdf(bytes, secret);
    } catch (error) {
      if (error instanceof Error && /password/i.test(error.message)) continue;
      throw error;
    }
    const pages = document.getPageCount();
    const result = await document.save();
    if ((await openPdf(result)).getPageCount() !== pages) throw new Error('PDF incomplet');
    return result;
  }
  throw new Refused('wrong-password');
}

async function office({ action, password }: CipherOrder, bytes: Buffer): Promise<Uint8Array> {
  if (action === 'protect') {
    if (!hasZipSignature(bytes)) throw new Refused('broken-document');
    const secret = password.normalize('NFC');
    const result = officeCrypto.encrypt(bytes, { password: secret });
    const back = await officeCrypto.decrypt(result, { password: secret });
    if (!isLocked(result) || !back.equals(bytes)) throw new Error('document mal chiffré');
    return result;
  }
  for (const secret of spellings(password)) {
    try {
      const result = await officeCrypto.decrypt(bytes, { password: secret });
      if (!hasZipSignature(result)) throw new Refused('broken-document');
      return result;
    } catch (error) {
      if (error instanceof Error && /password/i.test(error.message)) continue;
      throw error;
    }
  }
  throw new Refused('wrong-password');
}

function isLocked(bytes: Uint8Array): boolean {
  const finder = createLockFinder();
  finder.push(bytes);
  return finder.locked();
}

async function run(order: CipherOrder): Promise<CipherAnswer> {
  const bytes = Buffer.from(order.bytes.buffer, order.bytes.byteOffset, order.bytes.byteLength);
  try {
    const locked = isLocked(bytes);
    if (order.action === 'protect' && locked) throw new Refused('already-protected');
    if (order.action === 'unprotect' && !locked) throw new Refused('not-protected');
    return { type: 'done', bytes: await (order.kind === 'pdf' ? pdf : office)(order, bytes) };
  } catch (error) {
    return { type: 'failed', reason: error instanceof Refused ? error.reason : 'broken-document' };
  }
}

port.once('message', (order: CipherOrder) => {
  void run(order).then((answer) => {
    port.postMessage(answer);
  });
});
