// Fil séparé : compresse et chiffre une archive (D-113, D-114). Les contenus arrivent par messages, l'archive repart de
// même ; aucun accès au réseau, à la base ni au stockage.
import { parentPort } from 'node:worker_threads';
import * as zipjs from '@zip.js/zip.js';
import { Inbox } from './inbox.ts';
import { leaveWhenAsked } from './stop-worker.ts';
import type { FromWriter, ToWriter } from './zip-writer.ts';

const port = parentPort;
if (port === null) throw new Error('à lancer dans un fil séparé');
const say = (message: FromWriter) => {
  port.postMessage(message);
};

zipjs.configure({ useWebWorkers: false });

const orders = new Inbox<Exclude<ToWriter, { type: 'drained' }>>();
const drains = new Inbox<true>();
leaveWhenAsked(port);
port.on('message', (message: ToWriter) => {
  if (message.type === 'drained') drains.put(true);
  else orders.put(message);
});

/** Déjà compressés : les compresser encore coûte du temps et ne gagne rien. */
const COMPRESSED =
  /\.(7z|aac|apk|avif|br|bz2|docm|docx|epub|flac|gif|gz|heic|heif|jar|jpe?g|m4[av]|mkv|mov|mp[34]|odp|ods|odt|ogg|opus|png|pptm|pptx|rar|tgz|webm|webp|wma|wmv|xlsm|xlsx|xz|zip|zst)$/i;

/** Contenu reçu morceau par morceau, dont la taille est connue d'avance (format ZIP64 choisi d'après elle). */
class Incoming extends zipjs.Reader<null> {
  #left: number;

  constructor(size: number) {
    super(null);
    this.size = size;
    this.#left = size;
  }

  override createReadable(): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>(
      {
        pull: async (controller) => {
          if (this.#left > 0) {
            // L'accord donné ici demande le morceau suivant.
            say({ type: 'ready' });
            const chunk = await orders.next();
            if (chunk.type !== 'chunk') throw new Error('demande inattendue');
            this.#left -= chunk.bytes.length;
            controller.enqueue(chunk.bytes);
          }
          if (this.#left <= 0) controller.close();
        },
      },
      { highWaterMark: 0 },
    );
  }
}

async function run(): Promise<void> {
  const open = await orders.next();
  if (open.type !== 'open') throw new Error('demande inattendue');
  const zip = new zipjs.ZipWriter(
    new WritableStream<Uint8Array>({
      async write(bytes) {
        say({ type: 'out', bytes });
        await drains.next();
      },
    }),
    open.password === undefined ? {} : { password: open.password, encryptionStrength: 3 },
  );
  say({ type: 'ready' });
  for (;;) {
    const order = await orders.next();
    if (order.type === 'finish') break;
    if (order.type !== 'entry') throw new Error('demande inattendue');
    const dates = { lastModDate: order.modifiedAt, rawLastModDate: order.dosDate };
    if (order.size === null) {
      await zip.add(`${order.path}/`, undefined, { ...dates, directory: true });
    } else {
      await zip.add(order.path, new Incoming(order.size), {
        ...dates,
        level: COMPRESSED.test(order.path) ? 0 : 6,
      });
    }
    say({ type: 'ready' });
  }
  await zip.close();
  say({ type: 'end' });
}

run().catch(() => {
  say({ type: 'failed' });
});
