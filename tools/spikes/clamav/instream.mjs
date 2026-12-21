// Spike tâche 2 : client INSTREAM minimal, jetable (le vrai client est écrit en tâche 7).
// usage : node instream.mjs <hôte> <port> (--file <chemin> | --bytes <n>) [--chunk <o>] [--abort-after <o>]
//         [--stall-after <o> --stall-ms <ms>] [--no-terminate] [--raw <commande>]
import { createReadStream } from 'node:fs';
import { createConnection } from 'node:net';
import { randomBytes } from 'node:crypto';

const [host, portArg, ...rest] = process.argv.slice(2);
const opt = (name) => {
  const i = rest.indexOf(`--${name}`);
  return i === -1 ? undefined : rest[i + 1];
};
const flag = (name) => rest.includes(`--${name}`);
const chunkSize = Number(opt('chunk') ?? 65536);
const abortAfter = opt('abort-after') === undefined ? undefined : Number(opt('abort-after'));
const stallAfter = opt('stall-after') === undefined ? undefined : Number(opt('stall-after'));
const stallMs = Number(opt('stall-ms') ?? 0);
const raw = opt('raw');

const socket = createConnection({ host, port: Number(portArg) });
const started = Date.now();
let reply = '';
let sent = 0;
let error;
socket.on('data', (d) => {
  reply += d.toString('latin1');
});
socket.on('error', (e) => {
  error = e.code ?? e.message;
});
const closed = new Promise((resolve) => socket.on('close', resolve));
await new Promise((resolve) => socket.on('connect', resolve));

const write = (buf) =>
  new Promise((resolve, reject) => {
    if (socket.destroyed) return reject(new Error('socket fermé'));
    if (socket.write(buf)) resolve();
    else socket.once('drain', resolve);
  });

async function* source() {
  const file = opt('file');
  if (file) {
    for await (const c of createReadStream(file, { highWaterMark: chunkSize })) yield c;
  } else {
    const total = Number(opt('bytes'));
    const block = randomBytes(1 << 20);
    for (let done = 0; done < total; ) {
      const n = Math.min(chunkSize, total - done);
      const at = done % block.length;
      yield block.subarray(at, Math.min(at + n, block.length));
      done += n;
    }
  }
}

try {
  if (raw !== undefined) {
    await write(Buffer.from(`n${raw}\n`));
  } else {
    await write(Buffer.from('nINSTREAM\n'));
    for await (const c of source()) {
      const head = Buffer.alloc(4);
      head.writeUInt32BE(c.length);
      await write(Buffer.concat([head, c]));
      sent += c.length;
      if (abortAfter !== undefined && sent >= abortAfter) {
        socket.destroy();
        throw new Error('abandon volontaire');
      }
      if (stallAfter !== undefined && sent >= stallAfter) {
        await new Promise((r) => setTimeout(r, stallMs));
      }
    }
    if (!flag('no-terminate')) await write(Buffer.alloc(4));
  }
  await Promise.race([closed, new Promise((r) => setTimeout(r, Number(opt('wait-ms') ?? 600000)))]);
} catch (e) {
  error ??= e.message;
}
const ms = Date.now() - started;
console.log(
  JSON.stringify({
    reply: reply.replace(/\0/g, '\\0').trim(),
    sentBytes: sent,
    ms,
    mibPerS: sent ? Number((sent / 1048576 / (ms / 1000)).toFixed(1)) : 0,
    error,
  }),
);
socket.destroy();
process.exit(0);
