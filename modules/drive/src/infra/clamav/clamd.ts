// Client `clamd` par TCP (D-88, D-89) : commande `INSTREAM`, écrite pour NewGate (aucune bibliothèque ClamAV liée).
// Le contenu est non fiable : la réponse de clamd est lue avec prudence (taille bornée, forme stricte), et rien
// d'autre qu'un `OK` ou un `FOUND` complet, reçu après la fin du flux, n'est un verdict.
import { connect, type Socket } from 'node:net';
import type { ScanOutcome } from '../../domain/verdict.ts';

/** Verdict de clamd, ou la raison pour laquelle il n'y en a pas (le contenu reste alors `pending`). */
export type ClamdResult = ScanOutcome | { kind: 'error'; code: string };

export interface Scanner {
  /**
   * Passe le flux à clamd (`INSTREAM`). Le flux doit faire exactement `sizeBytes` octets : sinon, ou si la source
   * échoue, la connexion est coupée **sans** envoyer la fin du flux, donc sans verdict. Ne lève jamais.
   */
  scan(
    body: ReadableStream<Uint8Array>,
    sizeBytes: number,
    signal: AbortSignal,
  ): Promise<ClamdResult>;
  /** « ClamAV <version>/<base>/<date> », ou `unknown` si clamd répond autre chose. Lève si clamd est injoignable. */
  version(): Promise<string>;
}

/** Au-delà, la réponse n'est pas celle de clamd : erreur. */
const MAX_REPLY_BYTES = 1024;
/** Taille d'une trame envoyée : la mémoire du client ne dépend pas de la taille du contenu. */
const FRAME_BYTES = 65_536;
const SIGNATURE = /^[A-Za-z0-9._:-]{1,128}$/;
const VERSION = /^ClamAV [0-9A-Za-z.+-]{1,32}(\/[0-9]{1,10}\/[A-Za-z0-9: ]{1,40})?$/;

class ClamdFailure extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'ClamdFailure';
    this.code = code;
  }
}

export function parseClamdUrl(url: string): { host: string; port: number } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('NEWGATE_CLAMD_URL : adresse invalide (attendu : tcp://hôte:port)');
  }
  const port = Number(parsed.port);
  if (parsed.protocol !== 'tcp:' || parsed.hostname === '' || !Number.isInteger(port) || port < 1) {
    throw new Error('NEWGATE_CLAMD_URL : adresse invalide (attendu : tcp://hôte:port)');
  }
  return { host: parsed.hostname.replace(/^\[|\]$/g, ''), port };
}

/** Réponse de clamd à un INSTREAM terminé : `stream: OK`, `stream: <nom> FOUND`, tout le reste est une erreur. */
function parseReply(raw: string): ClamdResult {
  const reply = raw.replaceAll('\0', '').trim();
  if (reply === 'stream: OK') return { kind: 'ok' };
  const found = /^stream: (.*) FOUND$/.exec(reply);
  if (found !== null) {
    const name = found[1] ?? '';
    return { kind: 'found', signature: SIGNATURE.test(name) ? name : 'unknown' };
  }
  return { kind: 'error', code: reply.endsWith('ERROR') ? 'engine' : 'protocol' };
}

export function createClamdScanner(opts: {
  url: string;
  connectTimeoutMs?: number;
  /** Silence toléré pendant l'envoi (source ou clamd qui ne lit plus). clamd coupe de lui-même à 120 s (F5). */
  idleTimeoutMs?: number;
  /** Attente de la réponse après la fin du flux : `MaxScanTime` de clamd (5 min) plus une marge. */
  replyTimeoutMs?: number;
}): Scanner {
  const { host, port } = parseClamdUrl(opts.url);
  const connectTimeoutMs = opts.connectTimeoutMs ?? 5_000;
  const idleTimeoutMs = opts.idleTimeoutMs ?? 60_000;
  const replyTimeoutMs = opts.replyTimeoutMs ?? 360_000;

  function open(signal: AbortSignal): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host, port });
      const done = (error: ClamdFailure | null) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        socket.off('connect', onConnect);
        if (error === null) {
          socket.on('error', () => undefined); // les erreurs suivantes passent par `scan`
          resolve(socket);
        } else {
          socket.destroy();
          reject(error);
        }
      };
      const onConnect = () => {
        done(null);
      };
      const onAbort = () => {
        done(new ClamdFailure('aborted'));
      };
      const timer = setTimeout(() => {
        done(new ClamdFailure('timeout'));
      }, connectTimeoutMs);
      socket.once('connect', onConnect);
      socket.once('error', () => {
        done(new ClamdFailure('unreachable'));
      });
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Reçoit la réponse (jusqu'à la fin de ligne ou la fermeture), bornée. */
  function listen(socket: Socket, fail: (code: string) => void) {
    let reply = '';
    let settle: (value: string) => void = () => undefined;
    const done = new Promise<string>((resolve) => {
      settle = resolve;
    });
    socket.on('data', (chunk: Buffer) => {
      reply += chunk.toString('latin1');
      if (reply.length > MAX_REPLY_BYTES) fail('reply-too-long');
      else if (reply.includes('\n')) settle(reply);
    });
    socket.on('close', () => {
      if (reply.length > 0) settle(reply);
      else fail('closed');
    });
    socket.on('error', () => {
      fail('io');
    });
    return done;
  }

  return {
    async scan(body, sizeBytes, signal) {
      const reader = body.getReader();
      let socket: Socket | null = null;
      let timer: NodeJS.Timeout | undefined;
      const arm = (ms: number) => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          fail('timeout');
        }, ms);
      };
      let fail: (code: string) => void = () => undefined;
      const failed = new Promise<never>((_, reject) => {
        fail = (code) => {
          reject(new ClamdFailure(code));
        };
      });
      failed.catch(() => undefined);
      const onAbort = () => {
        fail('aborted');
      };
      try {
        if (signal.aborted) throw new ClamdFailure('aborted');
        signal.addEventListener('abort', onAbort, { once: true });
        const connected = await open(signal);
        socket = connected;
        const reply = listen(connected, fail);

        const write = async (data: Uint8Array) => {
          if (!connected.write(data)) {
            await new Promise<void>((resolve) => connected.once('drain', resolve));
          }
        };
        const send = async () => {
          await write(Buffer.from('nINSTREAM\n'));
          let sent = 0;
          for (;;) {
            arm(idleTimeoutMs);
            let next: ReadableStreamReadResult<Uint8Array>;
            try {
              next = await reader.read();
            } catch {
              throw new ClamdFailure('source');
            }
            if (next.done) break;
            for (let at = 0; at < next.value.length; at += FRAME_BYTES) {
              const piece = next.value.subarray(at, at + FRAME_BYTES);
              sent += piece.length;
              if (sent > sizeBytes) throw new ClamdFailure('size-mismatch');
              const frame = Buffer.allocUnsafe(4 + piece.length);
              frame.writeUInt32BE(piece.length, 0);
              frame.set(piece, 4);
              await write(frame);
              arm(idleTimeoutMs);
            }
          }
          if (sent !== sizeBytes) throw new ClamdFailure('size-mismatch');
          await write(Buffer.alloc(4));
          arm(replyTimeoutMs);
        };
        const sending = send();
        sending.catch(() => undefined);

        // Une réponse avant la fin du flux n'est jamais un verdict.
        const early = await Promise.race([sending.then(() => null), reply, failed]);
        if (early !== null) {
          const parsed = parseReply(early);
          return parsed.kind === 'error' ? parsed : { kind: 'error', code: 'protocol' };
        }
        return parseReply(await Promise.race([reply, failed]));
      } catch (error) {
        return { kind: 'error', code: error instanceof ClamdFailure ? error.code : 'io' };
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        socket?.destroy();
        reader.cancel().catch(() => undefined);
      }
    },

    async version() {
      const abort = new AbortController();
      const socket = await open(abort.signal);
      try {
        const text = await new Promise<string>((resolve, reject) => {
          let reply = '';
          const timer = setTimeout(() => {
            reject(new ClamdFailure('timeout'));
          }, idleTimeoutMs);
          const end = () => {
            clearTimeout(timer);
            resolve(reply);
          };
          socket.on('data', (chunk: Buffer) => {
            reply += chunk.toString('latin1');
            if (reply.length > MAX_REPLY_BYTES || reply.includes('\n')) end();
          });
          socket.on('close', end);
          socket.on('error', () => {
            clearTimeout(timer);
            reject(new ClamdFailure('io'));
          });
          socket.write('nVERSION\n');
        });
        const line = text.replaceAll('\0', '').trim();
        return VERSION.test(line) ? line : 'unknown';
      } finally {
        socket.destroy();
      }
    },
  };
}
