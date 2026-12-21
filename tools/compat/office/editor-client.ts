// Client minimal de Collabora, sans navigateur : il ouvre un document par la WebSocket de la page de
// l'éditeur, y tape du texte et l'enregistre. Sert aux tests (pnpm test:office) et à la répétition de
// restauration (pnpm ops:rehearse).
import { setTimeout as delay } from 'node:timers/promises';
import { type Dispatcher, WebSocket } from 'undici';

export interface EditorSession {
  /** Adresse de l'éditeur : http(s)://hôte[:port]. */
  url: string;
  /** Adresse du fichier sur l'hôte WOPI, vue de l'éditeur. */
  wopiSrc: string;
  token: string;
  /** Échéance du jeton, en millisecondes ; 0 : inconnue. */
  tokenTtl?: number;
  dispatcher?: Dispatcher;
  /** Délai d'ouverture de la WebSocket ; 30 s par défaut. */
  openTimeoutMs?: number;
}

/**
 * Ce qu'on peut citer d'un message de l'éditeur dans une erreur : son préfixe (`status:`, …). La suite
 * peut être le texte du document, et les erreurs finissent dans le résumé public de la CI.
 */
export const messagePrefix = (message: string): string => {
  const colon = message.indexOf(':');
  return (colon === -1 ? (message.split(/\s/, 1)[0] ?? '') : message.slice(0, colon + 1)).slice(
    0,
    60,
  );
};

export interface EditorClient {
  send(message: string): void;
  /** Premier message reçu qui commence par `prefix` ; erreur si l'éditeur coupe, ou après le délai. */
  waitFor(prefix: string, timeoutMs?: number): Promise<string>;
  /** Envoie `message`, puis attend la réponse : les messages déjà reçus ne comptent pas. */
  ask(message: string, prefix: string): Promise<string>;
  /** Document chargé et affichable. */
  loaded(): Promise<void>;
  /** Texte du document entier. */
  text(): Promise<string>;
  /** Tape `input` à la fin du document, et attend qu'il y soit. */
  type(input: string): Promise<void>;
  save(): void;
  close(): void;
}

export async function connectEditor(session: EditorSession): Promise<EditorClient> {
  const { wopiSrc, token, tokenTtl = 0, dispatcher, openTimeoutMs = 30_000 } = session;
  const query = `access_token=${token}&access_token_ttl=${String(tokenTtl)}`;
  const socket = new WebSocket(
    `${session.url.replace(/^http/, 'ws')}/cool/ws?WOPISrc=${encodeURIComponent(wopiSrc)}&${query}`,
    { headers: { origin: session.url }, ...(dispatcher === undefined ? {} : { dispatcher }) },
  );
  socket.binaryType = 'arraybuffer';
  const received: string[] = [];
  let closed = false;
  socket.addEventListener('message', ({ data }) => {
    received.push(typeof data === 'string' ? data : Buffer.from(data as ArrayBuffer).toString());
  });
  socket.addEventListener('close', () => {
    closed = true;
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(`WebSocket de l'éditeur jamais ouverte (délai de ${String(openTimeoutMs)} ms)`),
      );
      socket.close();
    }, openTimeoutMs);
    socket.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.addEventListener('error', ({ message }) => {
      clearTimeout(timer);
      reject(new Error(`WebSocket de l'éditeur refusée : ${message}`));
    });
  });

  async function waitFrom(start: number, prefix: string, timeoutMs = 60_000): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = received.slice(start).find((message) => message.startsWith(prefix));
      if (found !== undefined) return found;
      if (!closed && Date.now() < deadline) {
        await delay(50);
        continue;
      }
      const last = received.slice(-5).map(messagePrefix);
      throw new Error(
        `« ${prefix} » jamais reçu de l'éditeur (${closed ? 'connexion coupée' : 'délai dépassé'}) ; derniers messages : ${last.join(' | ')}`,
      );
    }
  }

  const send = (message: string) => {
    socket.send(message);
  };
  const ask = (message: string, prefix: string) => {
    const start = received.length;
    send(message);
    return waitFrom(start, prefix);
  };
  send('coolclient 0.1 1 0');
  send(`load url=${encodeURIComponent(`${wopiSrc}?${query}`)} lang=fr`);

  async function text(): Promise<string> {
    send('uno .uno:SelectAll');
    const reply = await ask(
      'gettextselection mimetype=text/plain;charset=utf-8',
      'textselectioncontent:',
    );
    return reply.slice('textselectioncontent:'.length).trim();
  }

  return {
    send,
    text,
    ask,
    waitFor: (prefix, timeoutMs) => waitFrom(0, prefix, timeoutMs),
    async loaded() {
      await waitFrom(0, 'status:');
    },
    async type(input) {
      const before = await text();
      send('uno .uno:GoToEndOfDoc');
      send(`textinput id=0 text=${encodeURIComponent(input)}`);
      // Rien n'annonce la fin de la frappe sans affichage : on relit le texte jusqu'à le voir changer.
      const deadline = Date.now() + 30_000;
      while ((await text()) === before) {
        if (Date.now() > deadline) throw new Error('texte tapé jamais vu dans le document');
        await delay(200);
      }
    },
    save() {
      send('save dontTerminateEdit=1 dontSaveIfUnmodified=0');
    },
    close() {
      socket.close();
    },
  };
}
