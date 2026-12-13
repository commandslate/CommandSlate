// The server side of a WebSocket (RFC 6455), as much as the gateway needs:
// text and binary messages, fragments, ping, pong and close; no extensions
// (permessage-deflate is never agreed). Written here rather than taken from
// npm, so the main process takes on no dependency for it.
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const ACCEPT_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const OP = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa } as const;

export type WsMessage = string | Uint8Array;

export type WsSocket = {
  sendText(text: string): void;
  sendBinary(bytes: Uint8Array): void;
  /** Bytes written but not yet taken by the OS: how far behind the tab is. */
  readonly buffered: number;
  close(code?: number, reason?: string): void;
  onMessage(listener: (message: WsMessage) => void): void;
  onClose(listener: () => void): void;
};

/** The Sec-WebSocket-Accept for a client's key. */
export function acceptKey(key: string): string {
  return createHash("sha1").update(key + ACCEPT_GUID).digest("base64");
}

/** One frame, server to client: never masked. */
function frame(opcode: number, payload: Uint8Array): Buffer {
  const length = payload.length;
  const head = length < 126 ? 2 : length < 0x10000 ? 4 : 10;
  const out = Buffer.allocUnsafe(head + length);
  out[0] = 0x80 | opcode;
  if (length < 126) out[1] = length;
  else if (length < 0x10000) {
    out[1] = 126;
    out.writeUInt16BE(length, 2);
  } else {
    out[1] = 127;
    out.writeBigUInt64BE(BigInt(length), 2);
  }
  out.set(payload, head);
  return out;
}

/**
 * Completes the upgrade [request] asked for on [socket], answering with
 * [protocol], and gives the open socket. The caller has already checked
 * everything about the request; this checks only that it is a WebSocket one.
 * Null (and the socket closed) when it is not.
 */
export function acceptWebSocket(request: IncomingMessage, socket: Duplex, head: Buffer, protocol: string, maxMessage: number): WsSocket | null {
  const key = request.headers["sec-websocket-key"];
  const upgrade = request.headers.upgrade?.toLowerCase();
  if (typeof key !== "string" || upgrade !== "websocket" || request.headers["sec-websocket-version"] !== "13") {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    return null;
  }
  socket.write(
    ["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${acceptKey(key)}`, `Sec-WebSocket-Protocol: ${protocol}`, "", ""].join("\r\n"),
  );

  const messageListeners: ((message: WsMessage) => void)[] = [];
  const closeListeners: (() => void)[] = [];
  let buffer: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
  let pieces: Buffer[] = [];
  let piecesLength = 0;
  let pieceOpcode = 0;
  let closed = false;

  /** Done with the connection: the listeners told once, the socket let go ([linger] gives a close frame time to leave). */
  const finish = (linger = false) => {
    if (closed) return;
    closed = true;
    if (linger) setTimeout(() => socket.destroy(), 1000).unref();
    else socket.destroy();
    for (const listener of closeListeners) listener();
  };
  const write = (opcode: number, payload: Uint8Array) => {
    if (closed || socket.destroyed) return;
    socket.write(frame(opcode, payload));
  };
  const close = (code = 1000, reason = "") => {
    if (closed) return;
    const why = Buffer.from(reason, "utf8").subarray(0, 120);
    const payload = Buffer.alloc(2 + why.length);
    payload.writeUInt16BE(code, 0);
    why.copy(payload, 2);
    write(OP.close, payload);
    socket.end();
    finish(true);
  };

  /** Reads every whole frame in the buffer; false once the connection is done. */
  const drain = (): boolean => {
    while (buffer.length >= 2) {
      const first = buffer[0]!;
      const second = buffer[1]!;
      const fin = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      // No extension was agreed, so no reserved bit may be set; and a client always masks.
      if ((first & 0x70) !== 0 || (second & 0x80) === 0) return close(1002, "protocol error"), false;
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return true;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return true;
        const big = buffer.readBigUInt64BE(2);
        if (big > BigInt(maxMessage)) return close(1009, "too large"), false;
        length = Number(big);
        offset = 10;
      }
      if (length > maxMessage) return close(1009, "too large"), false;
      if (buffer.length < offset + 4 + length) return true;
      const mask = buffer.subarray(offset, offset + 4);
      const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
      for (let i = 0; i < payload.length; i++) payload[i] = payload[i]! ^ mask[i & 3]!;
      buffer = buffer.subarray(offset + 4 + length);

      if (opcode >= 0x8) {
        // A control frame is never fragmented and carries at most 125 bytes.
        if (!fin || length > 125) return close(1002, "protocol error"), false;
        if (opcode === OP.close) return close(1000), false;
        if (opcode === OP.ping) write(OP.pong, payload);
        continue;
      }
      if (opcode === OP.continuation) {
        if (pieceOpcode === 0) return close(1002, "protocol error"), false;
      } else if (opcode === OP.text || opcode === OP.binary) {
        if (pieceOpcode !== 0) return close(1002, "protocol error"), false;
        pieceOpcode = opcode;
      } else return close(1002, "protocol error"), false;
      piecesLength += payload.length;
      if (piecesLength > maxMessage) return close(1009, "too large"), false;
      pieces.push(payload);
      if (!fin) continue;
      const whole = pieces.length === 1 ? pieces[0]! : Buffer.concat(pieces, piecesLength);
      const kind = pieceOpcode;
      pieces = [];
      piecesLength = 0;
      pieceOpcode = 0;
      let message: WsMessage;
      if (kind === OP.text) {
        try {
          message = new TextDecoder("utf-8", { fatal: true }).decode(whole);
        } catch {
          return close(1007, "not utf-8"), false;
        }
      } else message = new Uint8Array(whole.buffer, whole.byteOffset, whole.length);
      for (const listener of messageListeners) listener(message);
      if (closed) return false;
    }
    return true;
  };

  socket.on("data", (chunk: Buffer) => {
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    // A frame's header and mask are 14 bytes at most; anything past the cap and that is too much.
    if (buffer.length > maxMessage + 14) return void close(1009, "too large");
    drain();
  });
  socket.on("close", () => finish());
  socket.on("error", () => finish());
  socket.on("end", () => finish());
  if (buffer.length > 0) queueMicrotask(drain);

  return {
    sendText: (text) => write(OP.text, Buffer.from(text, "utf8")),
    sendBinary: (bytes) => write(OP.binary, bytes),
    get buffered() {
      return socket.writableLength;
    },
    close,
    onMessage: (listener) => void messageListeners.push(listener),
    onClose: (listener) => void closeListeners.push(listener),
  };
}
