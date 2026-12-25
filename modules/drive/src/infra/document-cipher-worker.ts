// Fil séparé : pose ou retire le mot de passe d'un document Office (D-115). Il ne reçoit que le document et le mot de passe ; aucun accès au
// réseau, à la base ni au stockage.
import { parentPort } from 'node:worker_threads';
import officeCrypto from 'officecrypto-tool';
import { hasZipSignature } from '../domain/office.ts';
import { createLockFinder } from '../domain/protection.ts';
import type { CipherFailure, CipherOrder } from './cipher-order.ts';
import type { CipherAnswer } from './document-cipher.ts';

const port = parentPort;
if (port === null) throw new Error('à lancer dans un fil séparé');

class Refused extends Error {
  readonly reason: CipherFailure;

  constructor(reason: CipherFailure) {
    super(reason);
    this.reason = reason;
  }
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
  // Le même mot de passe s'écrit de deux façons selon le clavier (`é` composé ou non).
  for (const secret of new Set([password, password.normalize('NFC')])) {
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
    return { type: 'done', bytes: await office(order, bytes) };
  } catch (error) {
    return { type: 'failed', reason: error instanceof Refused ? error.reason : 'broken-document' };
  }
}

port.once('message', (order: CipherOrder) => {
  void run(order).then((answer) => {
    port.postMessage(answer);
  });
});
