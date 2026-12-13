// One connection to cs-engine as an Effect resource: the socket closes with
// its scope, replies are matched to requests by id, and everything else lands
// in a log a caller waits on.
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";

import { Data, Deferred, Effect, Scope } from "effect";

import { controlFrame, FrameReader, inputFrame, type Frame } from "./frames.ts";
import type { Route, Transport } from "./transport.ts";
import { FRAME_CONTROL, PROTOCOL_VERSION } from "./wire.ts";

export type Message = Record<string, unknown>;

/** A refused request, a lost socket or a wait that ran out. */
export class WireError extends Data.TaggedError("WireError")<{
  readonly reason: string;
  readonly code?: string;
  /** The refusal whole, for a code that carries more than its message (a plugin conflict's revision). */
  readonly refusal?: Message;
}> {}

export interface Connection {
  readonly welcome: Message;
  /** Every frame that was not a reply, oldest first. */
  readonly log: Frame[];
  readonly isClosed: () => boolean;
  /** When the host last sent anything at all (ms since the epoch): a busy host that streams is still there. */
  readonly lastHeardAt: () => number;
  /** Sends [type] and waits for the reply with its id. */
  readonly request: (type: string, fields?: Message, timeoutMs?: number) => Effect.Effect<Message, WireError>;
  readonly input: (sessionId: string, data: string | Buffer) => Effect.Effect<void>;
  /** The first logged frame from [from] on that [match]es, waiting up to [timeoutMs]. */
  readonly waitFor: (
    match: (frame: Frame) => boolean,
    options?: { timeoutMs?: number; from?: number; what?: string },
  ) => Effect.Effect<Frame, WireError>;
  /** Waits until the host closes the socket. */
  readonly waitClosed: (timeoutMs?: number) => Effect.Effect<void, WireError>;
  /** Stops reading, so the host's backlog for this connection grows. */
  readonly pause: () => void;
  readonly resume: () => void;
}

export type Endpoint = { port: number; token: string };

const openSocket = (port: number): Effect.Effect<Socket, WireError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.callback<Socket, WireError>((resume) => {
      const socket = connect(port, "127.0.0.1");
      socket.once("connect", () => resume(Effect.succeed(socket)));
      socket.once("error", (e) => resume(Effect.fail(new WireError({ reason: `connect: ${e.message}` }))));
    }),
    (socket) => Effect.sync(() => socket.destroy()),
  );

/**
 * Where a long-lived client takes its frames. With a sink the log stays
 * empty, so a connection held for days keeps nothing.
 */
type Sink = { readonly frame: (frame: Frame) => void; readonly closed?: () => void };

/** A framed wire connection over any Duplex stream (TCP, LAN TLS, or relay TLS), before hello. */
export const rawStream = (stream: Duplex, sink?: Sink): Effect.Effect<Omit<Connection, "welcome">, WireError, Scope.Scope> =>
  Effect.gen(function* () {
    const reader = new FrameReader();
    const log: Frame[] = [];
    const pending = new Map<number, Deferred.Deferred<Message, WireError>>();
    let closed = false;
    let nextId = 1;
    let lastHeard = Date.now();

    const settle = (id: number, outcome: Effect.Effect<Message, WireError>) => {
      const waiter = pending.get(id);
      if (!waiter) return false;
      pending.delete(id);
      Effect.runSync(Deferred.complete(waiter, outcome));
      return true;
    };
    stream.on("data", (chunk: Buffer) => {
      lastHeard = Date.now();
      for (const frame of reader.push(chunk)) {
        if (frame.kind === FRAME_CONTROL && typeof frame.message.id === "number") {
          const m = frame.message;
          const outcome =
            m.type === "error"
              ? Effect.fail(new WireError({ reason: String(m.message), code: m.code as string | undefined, refusal: m }))
              : Effect.succeed(m);
          if (settle(m.id as number, outcome)) continue;
        }
        if (sink) sink.frame(frame);
        else log.push(frame);
      }
    });
    stream.on("close", () => {
      closed = true;
      sink?.closed?.();
      for (const id of [...pending.keys()]) {
        settle(id, Effect.fail(new WireError({ reason: "the host closed the connection" })));
      }
    });
    stream.on("error", () => {});

    const request = (type: string, fields: Message = {}, timeoutMs = 10_000) =>
      Effect.gen(function* () {
        if (closed) return yield* new WireError({ reason: "the connection is closed" });
        const id = nextId++;
        const answer = yield* Deferred.make<Message, WireError>();
        pending.set(id, answer);
        stream.write(controlFrame({ ...fields, type, id }));
        return yield* Deferred.await(answer).pipe(
          Effect.timeout(timeoutMs),
          Effect.catchTag("TimeoutError", () =>
            Effect.fail(new WireError({ reason: `no reply to ${type} in ${timeoutMs} ms` })),
          ),
          // A request given up on (timed out or interrupted) is no longer waited for: a connection held
          // for days would otherwise keep every one, and a late reply would settle nothing.
          Effect.ensuring(Effect.sync(() => pending.delete(id))),
        );
      });

    const waitFor: Connection["waitFor"] = (match, options = {}) =>
      Effect.gen(function* () {
        const deadline = Date.now() + (options.timeoutMs ?? 5_000);
        for (;;) {
          const found = log.slice(options.from ?? 0).find(match);
          if (found) return found;
          if (Date.now() > deadline) {
            return yield* new WireError({ reason: `waited for ${options.what ?? "a frame"}` });
          }
          yield* Effect.sleep(10);
        }
      });

    const waitClosed = (timeoutMs = 5_000) =>
      Effect.gen(function* () {
        const deadline = Date.now() + timeoutMs;
        while (!closed) {
          if (Date.now() > deadline) return yield* new WireError({ reason: "the host kept the connection open" });
          yield* Effect.sleep(10);
        }
      });

    return {
      log,
      isClosed: () => closed,
      lastHeardAt: () => lastHeard,
      request,
      input: (sessionId: string, data: string | Buffer) =>
        Effect.sync(() => {
          stream.write(inputFrame(sessionId, Buffer.isBuffer(data) ? data : Buffer.from(data)));
        }),
      waitFor,
      waitClosed,
      pause: () => stream.pause(),
      resume: () => stream.resume(),
    };
  });

/** A loopback socket with framing and reply matching, before any hello. */
export const raw = (port: number, sink?: Sink): Effect.Effect<Omit<Connection, "welcome">, WireError, Scope.Scope> =>
  Effect.gen(function* () {
    const socket = yield* openSocket(port);
    return yield* rawStream(socket, sink);
  });

/** A connection that has said hello with the host's token. */
export const open = (endpoint: Endpoint, sink?: Sink): Effect.Effect<Connection, WireError, Scope.Scope> =>
  Effect.gen(function* () {
    const conn = yield* raw(endpoint.port, sink);
    const welcome = yield* conn.request("hello", {
      protocolVersion: PROTOCOL_VERSION,
      token: endpoint.token,
    });
    if (welcome.type !== "welcome") {
      return yield* new WireError({ reason: `hello answered ${String(welcome.type)}` });
    }
    return { ...conn, welcome };
  });

/** A remote TLS connection authenticated with a per-device token over a route-agnostic Transport. */
export const openRemote = (
  transport: Transport,
  route: Route,
  pinnedCert: string,
  deviceToken: string,
  sink?: Sink,
): Effect.Effect<Connection, WireError, Scope.Scope> =>
  Effect.gen(function* () {
    const stream = yield* transport.open(route, { pinnedCert });
    const conn = yield* rawStream(stream, sink);
    const welcome = yield* conn.request("hello", {
      protocolVersion: PROTOCOL_VERSION,
      deviceToken,
    });
    if (welcome.type !== "welcome") {
      return yield* new WireError({ reason: `hello answered ${String(welcome.type)}` });
    }
    return { ...conn, welcome };
  });

export type PairedCredentials = {
  readonly deviceId: string;
  readonly deviceToken: string;
  readonly hostName: string;
  readonly protocolVersion: number;
  readonly capabilities: string[];
};

/** Redeems a single-use pairing secret over a cert-pinned Transport for a per-device token. */
export const pairRemote = (
  transport: Transport,
  route: Route,
  pinnedCert: string,
  secret: string,
  deviceName: string,
): Effect.Effect<PairedCredentials, WireError, Scope.Scope> =>
  Effect.gen(function* () {
    const stream = yield* transport.open(route, { pinnedCert });
    const conn = yield* rawStream(stream);
    const reply = yield* conn.request("pair", {
      secret,
      deviceName,
      protocolVersion: PROTOCOL_VERSION,
    });
    if (reply.type !== "paired" || typeof reply.deviceId !== "string" || typeof reply.deviceToken !== "string") {
      return yield* new WireError({ reason: `pair answered ${String(reply.type)}` });
    }
    return {
      deviceId: reply.deviceId,
      deviceToken: reply.deviceToken,
      hostName: typeof reply.hostName === "string" ? reply.hostName : "Remote host",
      protocolVersion: typeof reply.protocolVersion === "number" ? reply.protocolVersion : PROTOCOL_VERSION,
      capabilities: Array.isArray(reply.capabilities) ? (reply.capabilities as string[]) : [],
    };
  });
