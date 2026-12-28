import { describe, expect, it } from 'vitest';
import { closeFrame, FrameTracker, textFrame } from './websocket-frames.ts';

const frame = (first: number, size: number, masked = false): Buffer => {
  const mask = masked ? 0x80 : 0;
  const length =
    size < 126
      ? Buffer.from([mask | size])
      : size < 65_536
        ? Buffer.from([mask | 126, size >> 8, size & 255])
        : Buffer.concat([Buffer.from([mask | 127, 0, 0, 0, 0]), uint32(size)]);
  // 0xff partout : lu comme un en-tête, il donnerait une autre limite.
  return Buffer.concat([
    Buffer.from([first]),
    length,
    Buffer.alloc(masked ? 4 : 0, 0xff),
    Buffer.alloc(size, 0xff),
  ]);
};
const uint32 = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};

describe('FrameTracker', () => {
  it.each([
    ['empty', frame(0x81, 0)],
    ['short', frame(0x81, 125)],
    ['medium', frame(0x82, 126)],
    ['medium, masked', frame(0x82, 65_535, true)],
    ['long, masked', frame(0x82, 65_536, true)],
  ])('is between two messages only at the end of a frame (%s)', (_, bytes) => {
    for (const step of [1, 7, bytes.length]) {
      const tracker = new FrameTracker();
      expect(tracker.between).toBe(true);
      for (let at = 0; at < bytes.length; at += step) {
        tracker.feed(bytes.subarray(at, at + step));
        expect(tracker.between).toBe(at + step >= bytes.length);
      }
    }
  });

  it('waits for the last frame of a message sent in pieces, control frames aside', () => {
    const tracker = new FrameTracker();
    const states = [frame(0x01, 3), frame(0x89, 2), frame(0x00, 3), frame(0x80, 3)].map((f) => {
      tracker.feed(f);
      return tracker.between;
    });
    expect(states).toEqual([false, false, false, true]);
  });

  it('is between two frames inside a message left open, where a control frame may go', () => {
    const tracker = new FrameTracker();
    expect(tracker.betweenFrames).toBe(true);
    const states = [...frame(0x01, 2)].map((byte) => {
      tracker.feed(Uint8Array.of(byte));
      return tracker.betweenFrames;
    });
    expect(states).toEqual([false, false, false, true]);
    expect(tracker.between).toBe(false);
  });

  it('gives the bytes left before the end of the message', () => {
    const tracker = new FrameTracker();
    const [first, second] = [frame(0x81, 200), frame(0x81, 5)];
    tracker.feed(first.subarray(0, 50));
    expect(tracker.feedToBoundary(Buffer.concat([first.subarray(50), second]))).toBe(
      first.length - 50,
    );
    expect(tracker.between).toBe(true);
    tracker.feed(first.subarray(0, 50));
    expect(tracker.feedToBoundary(first.subarray(50, 60))).toBe(10);
    expect(tracker.between).toBe(false);
  });
});

describe('frames written by core', () => {
  it('are whole messages', () => {
    for (const bytes of [textFrame('x'.repeat(125)), closeFrame({ masked: true }), closeFrame()]) {
      const tracker = new FrameTracker();
      expect(tracker.feedToBoundary(bytes)).toBe(bytes.length);
      expect(tracker.between).toBe(true);
    }
    expect(textFrame('abc')).toEqual(Buffer.from([0x81, 3, 97, 98, 99]));
    // 1000 : fermeture normale. Le client masque ce qu'il envoie, le serveur non.
    expect(closeFrame()).toEqual(Buffer.from([0x88, 2, 3, 0xe8]));
    expect(closeFrame({ masked: true })).toEqual(Buffer.from([0x88, 0x82, 0, 0, 0, 0, 3, 0xe8]));
    expect(() => textFrame('x'.repeat(126))).toThrow();
  });
});
