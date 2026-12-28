// Relais de la connexion de l'éditeur (D-128). Collabora ne vérifie un droit qu'à l'ouverture : sans ce
// relais, une personne à qui l'accès est retiré voit la suite du document et y écrit encore, et le texte
// des autres se perd si elle ferme la dernière (mesuré). core tient donc chaque connexion, relit le droit
// et coupe. Il suit les limites des messages, sans lire leur contenu. L'adresse porte le jeton : ne jamais l'écrire au journal.
import {
  type IncomingMessage,
  request as httpRequest,
  type RequestOptions,
  STATUS_CODES,
} from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Duplex } from 'node:stream';
import type { AnyFastifyInstance } from '@newgate/platform/http';
import type { OfficeApi, OfficeSession } from '../application/office.ts';
import { closeFrame, FrameTracker, textFrame } from './websocket-frames.ts';

export interface EditorRelayLimits {
  /** Intervalle entre deux lectures des droits : le temps qu'une personne retirée reste au plus. */
  recheckMs: number;
  /** Réponse de l'éditeur à l'ouverture. */
  openMs: number;
  /** Fermeture en règle d'une connexion à couper ; au-delà, elle est coupée net. */
  closeMs: number;
}

export const DEFAULT_EDITOR_RELAY_LIMITS: EditorRelayLimits = {
  recheckMs: 5_000,
  openMs: 15_000,
  closeMs: 1_000,
};

const PATH = '/cool/ws';

/** Demande d'ouverture de la connexion de l'éditeur ; toute autre suit le chemin ordinaire. */
export const isEditorSocket = (request: IncomingMessage): boolean =>
  request.url?.split('?', 1)[0] === PATH && request.headers.upgrade?.toLowerCase() === 'websocket';

/**
 * Paramètres que la page de l'éditeur envoie (mesurés : à remesurer à chaque changement d'image). Un autre pourrait
 * changer ce que Collabora demande à core.
 */
const PARAMETERS = new Set([
  'WOPISrc',
  'access_token',
  'access_token_ttl',
  'no_auth_header',
  'permission',
  // Reprise d'une connexion perdue.
  'ReconnectToken',
  'compat',
]);
const VALUE = /^[A-Za-z0-9%._~:/-]*$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * Jeton et fichier de l'adresse ; null si elle peut se lire de deux façons. Collabora la lit à sa manière :
 * avec deux jetons, core surveillerait l'un et Collabora se servirait de l'autre.
 */
function readAddress(url: string, wopiUrl: string): { token: string; nodeId: string } | null {
  const found = new Map<string, string>();
  for (const pair of url.slice(PATH.length + 1).split('&')) {
    const equals = pair.indexOf('=');
    const name = pair.slice(0, equals);
    const value = pair.slice(equals + 1);
    if (equals < 0 || !PARAMETERS.has(name) || found.has(name) || !VALUE.test(value)) return null;
    found.set(name, value);
  }
  const token = found.get('access_token');
  const prefix = encodeURIComponent(`${wopiUrl}/wopi/files/`);
  const source = found.get('WOPISrc');
  if (token === undefined || source?.startsWith(prefix) !== true) return null;
  const nodeId = source.slice(prefix.length);
  return UUID.test(nodeId) ? { token, nodeId } : null;
}

function refuse(socket: Duplex, status: number, closeMs: number): void {
  if (socket.destroyed) return;
  // Un client qui ne ferme jamais son côté garderait sa place, et retiendrait l'arrêt de core.
  setTimeout(() => socket.destroy(), closeMs).unref();
  socket.end(
    `HTTP/1.1 ${String(status)} ${STATUS_CODES[status] ?? ''}\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n`,
  );
}

/** Raisons que la page de l'éditeur sait dire (mesuré) : elle prévient l'appli et ne tente pas de revenir. */
type Reason = 'accessrevoked' | 'accessdowngraded';

interface Connection {
  session: OfficeSession;
  /** Coupe net, ou en le disant à la personne. */
  cut(reason?: Reason): void;
}

export interface EditorRelay {
  /** Relit les droits tout de suite : une demande de l'API a pu en retirer un. */
  recheck(): void;
}

export function registerEditorRelay(
  app: AnyFastifyInstance,
  deps: {
    office: Pick<OfficeApi, 'resolve' | 'mayStay'>;
    /** Adresse de l'éditeur vue par core. */
    editorUrl: string;
    /** Adresse de core vue par l'éditeur : celle des fichiers qu'il ouvre. */
    wopiUrl: string;
    limits?: Partial<EditorRelayLimits>;
  },
): EditorRelay {
  const { office, wopiUrl } = deps;
  const limits = { ...DEFAULT_EDITOR_RELAY_LIMITS, ...deps.limits };
  const editor = new URL(deps.editorUrl);
  const send = editor.protocol === 'https:' ? httpsRequest : httpRequest;
  const connections = new Set<Connection>();
  let closing = false;

  const warn = (error: unknown, message: string) => {
    // Le nom seul : un message d'erreur peut citer l'adresse, donc le jeton.
    app.log.warn({ erreur: error instanceof Error ? error.name : 'inconnue' }, message);
  };

  function relay(request: IncomingMessage, socket: Duplex, head: Buffer, session: OfficeSession) {
    const options: RequestOptions = {
      host: editor.hostname.replace(/^\[|\]$/g, ''),
      port: editor.port === '' ? undefined : editor.port,
      path: request.url,
      headers: request.rawHeaders,
      agent: false,
      timeout: limits.openMs,
    };
    const upstream = send(options);
    let editorEnd: Duplex | null = null;
    let farewell: ((reason: Reason) => void) | null = null;
    const connection: Connection = {
      session,
      cut(reason) {
        if (!connections.delete(connection)) return;
        socket.off('close', drop);
        if (reason !== undefined && farewell !== null) {
          farewell(reason);
          return;
        }
        // Après l'ouverture, détruire la demande ne ferme plus la connexion.
        editorEnd?.destroy();
        upstream.destroy();
        socket.destroy();
      },
    };
    const drop = () => {
      connection.cut();
    };
    connections.add(connection);
    socket.on('close', drop);
    const fail = () => {
      if (farewell !== null || !connections.delete(connection)) return;
      socket.off('close', drop);
      refuse(socket, 502, limits.closeMs);
      upstream.destroy();
    };
    upstream.on('timeout', fail);
    upstream.on('error', fail);
    upstream.on('response', fail);
    upstream.on('upgrade', (response, editorSocket: Duplex, first: Buffer) => {
      editorSocket.on('error', drop);
      editorSocket.on('close', drop);
      if (!connections.has(connection)) {
        editorSocket.destroy();
        return;
      }
      editorEnd = editorSocket;
      farewell = join(socket, editorSocket, { head, first, headers: response.rawHeaders, drop });
    });
    upstream.end();
  }

  /** Relie les deux côtés ; rend de quoi les séparer en règle. */
  function join(
    browser: Duplex,
    editor: Duplex,
    opts: { head: Buffer; first: Buffer; headers: readonly string[]; drop: () => void },
  ): (reason: Reason) => void {
    const fromBrowser = new FrameTracker();
    const fromEditor = new FrameTracker();
    const onBrowser = (chunk: Buffer) => {
      fromBrowser.feed(chunk);
    };
    const onEditor = (chunk: Buffer) => {
      fromEditor.feed(chunk);
    };
    const lines = ['HTTP/1.1 101 Switching Protocols'];
    for (let i = 0; i + 1 < opts.headers.length; i += 2) {
      lines.push(`${opts.headers[i] ?? ''}: ${opts.headers[i + 1] ?? ''}`);
    }
    browser.write(`${lines.join('\r\n')}\r\n\r\n`);
    onEditor(opts.first);
    browser.write(opts.first);
    onBrowser(opts.head);
    editor.write(opts.head);
    browser.on('data', onBrowser);
    editor.on('data', onEditor);
    browser.pipe(editor);
    editor.pipe(browser);

    return (reason) => {
      browser.unpipe(editor);
      editor.unpipe(browser);
      browser.off('data', onBrowser);
      editor.off('data', onEditor);
      // La fin de l'un ne doit plus couper l'autre avant son dernier message.
      editor.off('close', opts.drop);
      const timer = setTimeout(() => {
        browser.destroy();
        editor.destroy();
      }, limits.closeMs);
      timer.unref();
      // Plus rien de cette personne n'atteint le document.
      browser.resume();
      // Sans fermeture en règle, Collabora garde la session quelques secondes ; si les autres partent
      // pendant ce temps, il enregistre avec son jeton, refusé, et leur texte est perdu (mesuré).
      // Un message laissé ouvert exprès n'y change rien ; seule une trame à moitié envoyée l'empêche.
      if (fromBrowser.betweenFrames) editor.end(closeFrame({ masked: true }));
      else editor.end();

      const tell = () => {
        browser.end(Buffer.concat([textFrame(`error: cmd=internal kind=${reason}`), closeFrame()]));
      };
      if (fromEditor.between) {
        editor.resume();
        tell();
        return;
      }
      const finish = (chunk: Buffer) => {
        browser.write(chunk.subarray(0, fromEditor.feedToBoundary(chunk)));
        if (!fromEditor.between) return;
        editor.off('data', finish);
        editor.resume();
        tell();
      };
      // Séparer les deux côtés a mis la lecture en pause.
      editor.on('data', finish).resume();
    };
  }

  async function accept(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const { headers } = request;
    const body =
      headers['content-length'] !== undefined || headers['transfer-encoding'] !== undefined;
    const target = body ? null : readAddress(request.url ?? '', wopiUrl);
    const session = target === null ? null : await office.resolve(target.token, target.nodeId);
    if (session === null) refuse(socket, 403, limits.closeMs);
    else if (closing) refuse(socket, 503, limits.closeMs);
    else if (!socket.destroyed) {
      relay(request, socket, head, session);
      // Un retrait a pu passer depuis la lecture du jeton, quand cette connexion n'était pas encore connue.
      recheck();
    }
  }

  app.server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    accept(request, socket, head).catch((error: unknown) => {
      warn(error, "connexion de l'éditeur impossible");
      refuse(socket, 503, limits.closeMs);
    });
  });

  /** Ce qui met fin à cette session, ou null. */
  async function endOf(session: OfficeSession): Promise<Reason | null> {
    if (await office.mayStay(session)) return null;
    const reads = session.canWrite && (await office.mayStay({ ...session, canWrite: false }));
    return reads ? 'accessdowngraded' : 'accessrevoked';
  }

  /** Une lecture par personne et par document, même avec plusieurs onglets. */
  async function recheckAll(): Promise<void> {
    const groups = new Map<string, Connection[]>();
    for (const connection of connections) {
      const { tenantId, nodeId, userId, canWrite } = connection.session;
      const key = [tenantId, nodeId, userId, canWrite].join(' ');
      groups.set(key, [...(groups.get(key) ?? []), connection]);
    }
    for (const group of groups.values()) {
      const [first] = group;
      if (first === undefined) continue;
      let reason: Reason | null;
      try {
        reason = await endOf(first.session);
      } catch (error) {
        // Base injoignable : personne n'a pu retirer un droit non plus, et couper perdrait du texte.
        warn(error, "droit illisible, connexion de l'éditeur gardée");
        continue;
      }
      if (reason === null) continue;
      app.log.info({ nodeId: first.session.nodeId, reason }, "connexion de l'éditeur coupée");
      for (const connection of group) connection.cut(reason);
    }
  }

  let checking = false;
  let again = false;
  function recheck(): void {
    if (connections.size === 0) return;
    if (checking) {
      again = true;
      return;
    }
    checking = true;
    void recheckAll().finally(() => {
      checking = false;
      if (!again) return;
      again = false;
      recheck();
    });
  }
  const timer = setInterval(recheck, limits.recheckMs);
  timer.unref();

  // Avant la fermeture du serveur, qui attendrait la fin de ces connexions.
  app.addHook('preClose', (done) => {
    closing = true;
    clearInterval(timer);
    for (const connection of [...connections]) connection.cut();
    done();
  });

  return { recheck };
}
