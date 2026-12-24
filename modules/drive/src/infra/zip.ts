// Archive ZIP écrite en flux : sans compression ni fichier temporaire, un contenu ouvert à la fois. Le format
// (ZIP64, noms en UTF-8) vient de client-zip ; ici, ce qu'il ne fait pas : arrêter la lecture en cours quand le
// lecteur part, et refuser un contenu qui n'a pas la taille annoncée.
import { makeZip } from 'client-zip';

export interface ZipInput {
  /** Relatif, séparé par `/`. Un dossier n'a pas de `body`. */
  path: string;
  modifiedAt: Date;
  body?: ReadableStream<Uint8Array>;
  /** Taille exacte de `body`, en octets. */
  size?: number;
}

export class ZipSizeMismatchError extends Error {
  constructor() {
    super("Contenu d'une autre taille que celle enregistrée");
    this.name = 'ZipSizeMismatchError';
  }
}

/**
 * Le format note l'heure d'une horloge, sans fuseau, et client-zip y met celle du serveur. Rend une date dont l'heure
 * locale est celle de ce fuseau ; heure universelle s'il est absent ou inconnu ici.
 */
export function wallClock(timeZone: string | undefined): (instant: Date) => Date {
  const options = { dateStyle: 'short', timeStyle: 'medium' } as const;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('sv-SE', { ...options, timeZone: timeZone ?? 'UTC' });
  } catch {
    format = new Intl.DateTimeFormat('sv-SE', { ...options, timeZone: 'UTC' });
  }
  // Suédois : « 2026-07-14 22:00:00 ». Sans « Z », lu comme une heure locale.
  return (instant) => new Date(format.format(instant).replace(' ', 'T'));
}

/**
 * L'archive de ces éléments, lus un par un au rythme du lecteur. Toute erreur (source, taille) fait échouer le
 * flux : une archive incomplète ne se termine jamais normalement. `inputs` reçoit le signal du départ du lecteur : à
 * lui de s'arrêter s'il travaille longtemps sans rien produire. `timeZone` : fuseau des dates (nom IANA).
 */
export function zipStream(
  inputs: (left: AbortSignal) => AsyncIterable<ZipInput>,
  timeZone?: string,
): ReadableStream<Uint8Array> {
  const clock = wallClock(timeZone);
  const left = new AbortController();
  let current: ReadableStreamDefaultReader<Uint8Array> | null = null;

  async function* exact(body: ReadableStream<Uint8Array>, size: number) {
    const reader = body.getReader();
    current = reader;
    let received = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        if (received > size) throw new ZipSizeMismatchError();
        yield value;
      }
      if (received !== size) throw new ZipSizeMismatchError();
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error;
    } finally {
      current = null;
    }
  }

  async function* files() {
    for await (const { path, modifiedAt, body, size = 0 } of inputs(left.signal)) {
      if (left.signal.aborted) {
        await body?.cancel();
        return;
      }
      const lastModified = clock(modifiedAt);
      yield body === undefined
        ? { name: path, lastModified }
        : { name: path, lastModified, input: exact(body, size), size };
    }
  }

  const zip = makeZip(files()).getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await zip.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel(reason) {
      left.abort();
      // L'annulation remonte à la source en erreur, et n'intéresse plus personne.
      await Promise.allSettled([current?.cancel(reason), zip.cancel(reason)]);
    },
  });
}
