// Frames on the session wire: a type byte, a 4-byte big-endian length, then
// the payload. Session frames start with a one-byte id length and the id.
import {
  FRAME_CONTROL,
  FRAME_INPUT,
  FRAME_LINES,
  FRAME_OUTPUT,
  MAX_FRAME_BYTES,
} from "./wire.ts";

export type Frame =
  | { kind: typeof FRAME_CONTROL; message: Record<string, unknown> }
  | { kind: typeof FRAME_OUTPUT; sessionId: string; bytes: Buffer }
  | { kind: typeof FRAME_LINES; sessionId: string; lines: PipeLine[] };

/** One numbered pipe line; [seq] rises across both streams. */
export type PipeLine = { seq: number; stream: number; bytes: Buffer };

function encode(kind: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head.writeUInt8(kind, 0);
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

export function controlFrame(message: object): Buffer {
  return encode(FRAME_CONTROL, Buffer.from(JSON.stringify(message), "utf8"));
}

export function inputFrame(sessionId: string, data: Buffer): Buffer {
  const id = Buffer.from(sessionId, "utf8");
  return encode(FRAME_INPUT, Buffer.concat([Buffer.of(id.length), id, data]));
}

function sessionPayload(payload: Buffer): [string, Buffer] {
  const idLength = payload.readUInt8(0);
  return [
    payload.subarray(1, 1 + idLength).toString("utf8"),
    payload.subarray(1 + idLength),
  ];
}

function decodeLines(data: Buffer): PipeLine[] {
  const lines: PipeLine[] = [];
  let at = 0;
  while (at < data.length) {
    const seq = Number(data.readBigInt64BE(at));
    const stream = data.readUInt8(at + 8);
    const length = data.readUInt32BE(at + 9);
    at += 13;
    lines.push({ seq, stream, bytes: data.subarray(at, at + length) });
    at += length;
  }
  return lines;
}

/** Splits a byte stream into frames, holding a partial one until it is whole. */
export class FrameReader {
  #chunks: Buffer[] = [];
  #total = 0;

  /** Reads the 5-byte frame header across chunk boundaries without copying. */
  #peekHeader(): { kind: number; length: number } {
    const first = this.#chunks[0]!;
    if (first.length >= 5) {
      return { kind: first.readUInt8(0), length: first.readUInt32BE(1) };
    }
    const header = Buffer.allocUnsafe(5);
    let copied = 0;
    for (const chunk of this.#chunks) {
      const need = 5 - copied;
      const take = Math.min(need, chunk.length);
      chunk.copy(header, copied, 0, take);
      copied += take;
      if (copied === 5) break;
    }
    return { kind: header.readUInt8(0), length: header.readUInt32BE(1) };
  }

  push(chunk: Buffer): Frame[] {
    if (chunk.length === 0) return [];
    this.#chunks.push(chunk);
    this.#total += chunk.length;
    const frames: Frame[] = [];
    while (this.#total >= 5) {
      const { kind, length } = this.#peekHeader();
      if (length > MAX_FRAME_BYTES) {
        throw new Error(`frame of ${length} bytes is over the limit`);
      }
      const need = 5 + length;
      if (this.#total < need) break;
      const flat = this.#chunks.length === 1 ? this.#chunks[0]! : Buffer.concat(this.#chunks, this.#total);
      const payload = flat.subarray(5, need);
      const rest = flat.subarray(need);
      this.#chunks = rest.length > 0 ? [rest] : [];
      this.#total = rest.length;
      const frame = decode(kind, payload);
      if (frame) frames.push(frame);
    }
    return frames;
  }
}

/** Null for a frame type a client never receives, which it skips. */
function decode(kind: number, payload: Buffer): Frame | null {
  switch (kind) {
    case FRAME_CONTROL:
      return { kind, message: JSON.parse(payload.toString("utf8")) };
    case FRAME_OUTPUT: {
      const [sessionId, bytes] = sessionPayload(payload);
      return { kind, sessionId, bytes };
    }
    case FRAME_LINES: {
      const [sessionId, data] = sessionPayload(payload);
      return { kind, sessionId, lines: decodeLines(data) };
    }
    default:
      return null;
  }
}
