// The wire between a browser tab's web bridge (renderer/webBridge.ts) and the
// gateway in the main process (main/gateway/). One WebSocket per tab:
//
// - tab -> gateway, text: `{ id?, ch, args }`, a bridge call on a CHANNEL
//   entry. With an id the tab waits for the answer; without one it is a
//   fire-and-forget call (`input`, `menu`, ...).
// - gateway -> tab, text: `{ id, ok: true, value }` or `{ id, ok: false,
//   error }` for a call; `{ event }` for a BridgeEvent; `{ hello }` once, first.
// - gateway -> tab, binary: a terminal's output (`encodeOutput`), the one
//   event that is bytes and comes often, kept out of JSON.
//
// Bytes inside a JSON message (a pasted picture, a WAV) go as base64 under
// BYTES_KEY, so a Uint8Array arrives as one.
import type { BridgeEvent } from "./bridge.ts";

/** The subprotocol the gateway answers with; the tab offers it with its token. */
export const GATEWAY_PROTOCOL = "cs-gateway.1";
/** The token rides as a second subprotocol, `cs-token.<token>`: a header, never the request line. */
export const TOKEN_PROTOCOL_PREFIX = "cs-token.";
/** The WebSocket's path on the gateway. */
export const SOCKET_PATH = "/ws";
/** Where a tab loads a `cs-file:` address: `/cs-file/<fileKey>/<host>/<path>`. */
export const LOCAL_FILE_PATH = "/cs-file/";

/** The largest message either side takes: a plugin's document or a dropped file, with room. */
export const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;

const BYTES_KEY = "$cs.bytes";

export type GatewayCall = { id?: number; ch: string; args: unknown[] };

/** What the gateway says first: the tab's number and the key its `cs-file:` addresses carry. */
export type GatewayHello = { tab: number; fileKey: string };

export type GatewayMessage =
  | { hello: GatewayHello }
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string }
  | { event: BridgeEvent };

function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

function fromBase64(text: string): Uint8Array {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** [value] as JSON, any Uint8Array (or Node Buffer) in it as base64. */
export function encodeMessage(value: unknown): string {
  return JSON.stringify(value, function (key, item: unknown) {
    // JSON.stringify has already called a Buffer's toJSON by now; the holder still has the bytes.
    const raw: unknown = (this as Record<string, unknown>)[key];
    if (raw instanceof Uint8Array) return { [BYTES_KEY]: toBase64(raw) };
    return item;
  });
}

/** [text] parsed, the base64 back to Uint8Array; throws on what is not JSON. */
export function decodeMessage(text: string): unknown {
  return JSON.parse(text, (_key, item: unknown) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const keys = Object.keys(item);
      const coded = (item as Record<string, unknown>)[BYTES_KEY];
      if (keys.length === 1 && typeof coded === "string") return fromBase64(coded);
    }
    return item;
  });
}

/** A call as the tab sent it, or null for anything else. */
export function asCall(value: unknown): GatewayCall | null {
  if (!value || typeof value !== "object") return null;
  const { id, ch, args } = value as Record<string, unknown>;
  if (typeof ch !== "string" || !Array.isArray(args)) return null;
  if (id !== undefined && (typeof id !== "number" || !Number.isSafeInteger(id))) return null;
  return id === undefined ? { ch, args } : { id, ch, args };
}

/** The binary frame's first byte: what it carries. */
const OUTPUT_FRAME = 1;

/** A terminal's output as one binary frame: the kind, the session id's length and the id, then the bytes. */
export function encodeOutput(sessionId: string, bytes: Uint8Array): Uint8Array {
  const id = new TextEncoder().encode(sessionId);
  if (id.length > 0xffff) throw new Error("session id too long");
  const frame = new Uint8Array(3 + id.length + bytes.length);
  frame[0] = OUTPUT_FRAME;
  frame[1] = id.length >> 8;
  frame[2] = id.length & 0xff;
  frame.set(id, 3);
  frame.set(bytes, 3 + id.length);
  return frame;
}

/** The output event a binary frame carries, or null for a frame that is not one. */
export function decodeOutput(frame: Uint8Array): Extract<BridgeEvent, { type: "output" }> | null {
  if (frame.length < 3 || frame[0] !== OUTPUT_FRAME) return null;
  const length = (frame[1]! << 8) | frame[2]!;
  if (frame.length < 3 + length) return null;
  const sessionId = new TextDecoder().decode(frame.subarray(3, 3 + length));
  return { type: "output", sessionId, bytes: frame.slice(3 + length) };
}
