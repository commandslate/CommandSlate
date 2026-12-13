// cs-engine as a UI holds it: one connection kept for as long as its scope,
// requests typed by the wire, and everything the engine pushes handed to one
// listener as it arrives. `supervise` keeps such a connection alive across an
// engine restart.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { Deferred, Effect, Scope } from "effect";

import type { PipeLine } from "./frames.ts";
import { createTransportRegistry, type Route, type Transport, type TransportRegistry } from "./transport.ts";
import { FRAME_CONTROL, FRAME_LINES, FRAME_OUTPUT, PROTOCOL_VERSION, type Reply, type Request, type WelcomeReply } from "./wire.ts";
import * as Connection from "./connection.ts";
import { WireError } from "./connection.ts";

/** What the engine sends unasked. */
export type EngineEvent =
  | { readonly type: "output"; readonly sessionId: string; readonly bytes: Buffer }
  | { readonly type: "lines"; readonly sessionId: string; readonly lines: PipeLine[] }
  /** exited, gap, threadRecords, threadsChanged, teamChanged. */
  | { readonly type: "notice"; readonly reply: Reply };

/** A request without its id, per member so the union keeps its fields. */
export type RequestBody<T extends Request = Request> = T extends Request ? Omit<T, "id"> : never;

export interface Engine {
  readonly welcome: WelcomeReply;
  /** Sends [body] and waits for its reply; a refusal fails with its code. */
  readonly ask: (body: RequestBody, timeoutMs?: number) => Effect.Effect<Reply, WireError>;
  readonly input: (sessionId: string, data: string | Buffer) => Effect.Effect<void>;
  /** Done when the engine closes the socket. */
  readonly closed: Effect.Effect<void>;
  /** When the engine last sent anything (ms since the epoch); a remote one's heartbeat reads it. */
  readonly lastHeardAt?: () => number;
}

/** The data root the app and its engine use: the override, else the platform's. */
export function defaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.COMMANDSLATE_DATA_DIR) return env.COMMANDSLATE_DATA_DIR;
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  if (process.platform === "win32") return join(env.APPDATA ?? join(home, "AppData", "Roaming"), "commandslate");
  if (process.platform === "darwin") return join(home, "Library", "Application Support", "commandslate");
  return join(env.XDG_DATA_HOME ?? join(home, ".local", "share"), "commandslate");
}

function readEndpoint(dataDir: string): Connection.Endpoint | null {
  try {
    const body = JSON.parse(readFileSync(join(dataDir, "daemon.endpoint"), "utf8"));
    return typeof body.port === "number" && typeof body.token === "string"
      ? { port: body.port, token: body.token }
      : null;
  } catch {
    return null;
  }
}

/** A connection that has said hello, with pushes going to [onEvent]. */
export const connect = (
  endpoint: Connection.Endpoint,
  onEvent: (event: EngineEvent) => void,
): Effect.Effect<Engine, WireError, Scope.Scope> =>
  Effect.gen(function* () {
    const gone = yield* Deferred.make<void>();
    const conn = yield* Connection.open(endpoint, {
      frame: (frame) => {
        if (frame.kind === FRAME_OUTPUT) onEvent({ type: "output", sessionId: frame.sessionId, bytes: frame.bytes });
        else if (frame.kind === FRAME_LINES) onEvent({ type: "lines", sessionId: frame.sessionId, lines: frame.lines });
        else if (frame.kind === FRAME_CONTROL) onEvent({ type: "notice", reply: frame.message as Reply });
      },
      closed: () => Effect.runSync(Deferred.succeed(gone, undefined)),
    });
    const welcome = conn.welcome as WelcomeReply;
    if (welcome.protocolVersion !== PROTOCOL_VERSION) {
      return yield* new WireError({
        reason: `the engine speaks protocol ${welcome.protocolVersion}, not ${PROTOCOL_VERSION}`,
      });
    }
    return {
      welcome,
      ask: (body, timeoutMs) => {
        const { type, ...fields } = body;
        return conn.request(type, fields, timeoutMs) as Effect.Effect<Reply, WireError>;
      },
      input: conn.input,
      closed: Deferred.await(gone),
    };
  });

type Supervised = "starting" | "ready" | "lost";

interface SuperviseOptions {
  readonly dataDir: string;
  /** The engine to start when none answers on [dataDir]; none is started without it. */
  readonly executable?: string;
  readonly onEvent: (event: EngineEvent) => void;
  /** Called with the engine on every connect, and with null when it is lost. */
  readonly onState: (state: Supervised, engine: Engine | null, why?: string) => void;
  /** Settings > Agents' "Run agents on efficiency cores", read when the engine is started. */
  readonly backgroundPriority?: () => boolean;
  /** Passed to an engine started here, which reports it as `daemonVersion`. */
  readonly appVersion?: string;
  /** True while the engine is replacing itself (upg1): it comes back on its own, so none is started. */
  readonly holdStart?: () => boolean;
}

/** macOS `taskpolicy`: runs a program under a QoS clamp its descendants inherit. */
const TASK_POLICY = "/usr/sbin/taskpolicy";

/**
 * On macOS with [background], under `taskpolicy -c
 * utility`, which every agent the engine starts inherits (utility, not
 * background, which throttles disk I/O).
 */
function engineLaunch(executable: string, args: string[], background: boolean, platform: string = process.platform): { executable: string; args: string[] } {
  if (platform === "darwin" && background && existsSync(TASK_POLICY)) {
    return { executable: TASK_POLICY, args: ["-c", "utility", executable, ...args] };
  }
  return { executable, args };
}

/** Starts the engine detached, so it and its sessions outlive this client as they outlive the app. */
function startEngine(executable: string, dataDir: string, background: boolean, appVersion?: string): void {
  const version = appVersion ? ["--app-version", appVersion] : [];
  const launch = engineLaunch(executable, ["serve", "--data-dir", dataDir, ...version], background);
  const child = spawn(launch.executable, launch.args, {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, COMMANDSLATE_DATA_DIR: dataDir },
  });
  child.on("error", () => {});
  child.unref();
}

/**
 * Holds a connection to the engine on [dataDir] for as long as it is run:
 * connects, starts the engine once when nothing answers, and reconnects when
 * the socket closes. Interrupt it to stop.
 */
export const supervise = (options: SuperviseOptions): Effect.Effect<never> => {
  let started = false;
  const once = Effect.scoped(
    Effect.gen(function* () {
      const endpoint = readEndpoint(options.dataDir);
      if (!endpoint) return yield* new WireError({ reason: `no engine endpoint in ${options.dataDir}` });
      const engine = yield* connect(endpoint, options.onEvent);
      started = false;
      options.onState("ready", engine);
      yield* engine.closed;
      return yield* new WireError({ reason: "the engine closed the connection" });
    }),
  ).pipe(
    Effect.catch((e: WireError) =>
      Effect.sync(() => {
        options.onState(started ? "starting" : "lost", null, e.reason);
        if (!started && !options.holdStart?.() && options.executable && existsSync(options.executable)) {
          started = true;
          startEngine(options.executable, options.dataDir, options.backgroundPriority?.() ?? false, options.appVersion);
          options.onState("starting", null, e.reason);
        }
      }),
    ),
    Effect.andThen(Effect.sleep(500)),
  );
  return Effect.forever(once);
};

/** A remote TLS engine connection over any route-agnostic Transport. */
export const connectRemote = (
  transport: Transport,
  route: Route,
  pinnedCert: string,
  deviceToken: string,
  onEvent: (event: EngineEvent) => void,
): Effect.Effect<Engine, WireError, Scope.Scope> =>
  Effect.gen(function* () {
    const gone = yield* Deferred.make<void>();
    const conn = yield* Connection.openRemote(transport, route, pinnedCert, deviceToken, {
      frame: (frame) => {
        if (frame.kind === FRAME_OUTPUT) onEvent({ type: "output", sessionId: frame.sessionId, bytes: frame.bytes });
        else if (frame.kind === FRAME_LINES) onEvent({ type: "lines", sessionId: frame.sessionId, lines: frame.lines });
        else if (frame.kind === FRAME_CONTROL) onEvent({ type: "notice", reply: frame.message as Reply });
      },
      closed: () => Effect.runSync(Deferred.succeed(gone, undefined)),
    });
    const welcome = conn.welcome as WelcomeReply;
    if (welcome.protocolVersion !== PROTOCOL_VERSION) {
      return yield* new WireError({
        code: "protocolMismatch",
        reason: `the remote engine speaks protocol ${welcome.protocolVersion}, not ${PROTOCOL_VERSION}`,
      });
    }
    return {
      welcome,
      ask: (body, timeoutMs) => {
        const { type, ...fields } = body;
        return conn.request(type, fields, timeoutMs) as Effect.Effect<Reply, WireError>;
      },
      input: conn.input,
      closed: Deferred.await(gone),
      lastHeardAt: conn.lastHeardAt,
    };
  });

export type RemoteState = "connecting" | "ready" | "offline" | "auth_failed" | "cert_mismatch" | "version_mismatch";

export interface SuperviseRemoteOptions {
  readonly routes: readonly Route[];
  readonly pinnedCert: string;
  readonly deviceToken: string;
  readonly transports?: TransportRegistry;
  readonly initialBackoffMs?: number;
  readonly maxBackoffMs?: number;
  /** How often a connected host is asked whether it is still there. */
  readonly heartbeatMs?: number;
  /** How long one such ask may go unanswered before the host counts as gone. */
  readonly heartbeatTimeoutMs?: number;
  /**
   * How long a host that refused for a reason that may pass (another protocol
   * version, until one of the two is updated; another certificate at its
   * address, until the address is its own again) is left before it is tried again.
   */
  readonly slowRetryMs?: number;
  readonly onEvent: (event: EngineEvent) => void;
  readonly onState: (state: RemoteState, engine: Engine | null, why?: string) => void;
}

/**
 * Fails once [engine] leaves a `stats` ask unanswered for [timeoutMs]. A host
 * that sleeps or drops off the network closes nothing, so without this its
 * connection would read as ready until a write timed out. Any answer, a
 * refusal too, is the host being there.
 */
const heartbeat = (engine: Engine, everyMs: number, timeoutMs: number): Effect.Effect<never, WireError> =>
  Effect.gen(function* () {
    yield* Effect.sleep(everyMs);
    const answered = yield* engine.ask({ type: "stats" }, timeoutMs * 4).pipe(Effect.exit, Effect.timeoutOption(timeoutMs));
    // A host busy on a long request but still sending (a terminal's output, a chat's lines) is there.
    const heard = engine.lastHeardAt ? Date.now() - engine.lastHeardAt() < timeoutMs : false;
    if (answered._tag === "None" && !heard) {
      return yield* new WireError({ reason: `the remote host has not answered for ${Math.round(timeoutMs / 1000)} s`, code: "timeout" });
    }
  }).pipe(Effect.forever);

/**
 * Holds a connection to a remote environment over its routes, reconnecting
 * with exponential backoff on transient failures. A revoked device stops it;
 * another protocol version or another certificate at every route is shown
 * and tried again every [slowRetryMs], since either may pass on its own.
 */
export const superviseRemote = (options: SuperviseRemoteOptions): Effect.Effect<void> => {
  const registry = options.transports ?? createTransportRegistry();
  const initialBackoff = options.initialBackoffMs ?? 1_000;
  const maxBackoff = options.maxBackoffMs ?? 30_000;

  const slowRetry = options.slowRetryMs ?? 5 * 60_000;

  return Effect.gen(function* () {
    let backoff = initialBackoff;
    // The last try ended on a refusal that may pass: it stays on screen while the host is tried again.
    let held = false;
    for (;;) {
      if (!held) options.onState("connecting", null);
      const outcome = yield* Effect.scoped(
        Effect.gen(function* () {
          let lastError: WireError | null = null;
          let otherCert: WireError | null = null;
          for (const route of options.routes) {
            const transport = registry.get(route.kind);
            if (!transport) {
              lastError = new WireError({ reason: `no transport registered for route kind "${route.kind}"` });
              continue;
            }
            const connected = yield* connectRemote(transport, route, options.pinnedCert, options.deviceToken, options.onEvent).pipe(
              Effect.map((eng) => ({ ok: true as const, eng })),
              Effect.catch((e: WireError) => Effect.succeed({ ok: false as const, error: e })),
            );
            if (!connected.ok) {
              lastError = connected.error;
              // The device and the protocol are the host's own: every route would hear the same.
              if (connected.error.code === "deviceRevoked" || connected.error.code === "protocolMismatch") {
                return yield* connected.error;
              }
              // Another certificate belongs to this route's address alone, which may be another
              // computer's now: the TLS pin refused it before any token went, and the next route may reach the host.
              if (connected.error.code === "cert_mismatch") otherCert = connected.error;
              continue;
            }
            backoff = initialBackoff;
            held = false;
            options.onState("ready", connected.eng);
            // Leaving the scope on either end destroys the stream, so a host that went quiet is reconnected to.
            yield* Effect.raceFirst(connected.eng.closed, heartbeat(connected.eng, options.heartbeatMs ?? 15_000, options.heartbeatTimeoutMs ?? 10_000));
            return yield* new WireError({ reason: "the remote host closed the connection" });
          }
          return yield* otherCert ?? lastError ?? new WireError({ reason: "no routes configured for environment" });
        }),
      ).pipe(
        Effect.map(() => ({ next: "retry" as const })),
        Effect.catch((e: WireError) =>
          Effect.sync(() => {
            if (e.code === "deviceRevoked") {
              // Only pairing again gives a token the host takes.
              options.onState("auth_failed", null, e.reason);
              return { next: "stop" as const };
            }
            // Either may pass without the operator here: an update on one side, the address its own again.
            if (e.code === "cert_mismatch") {
              options.onState("cert_mismatch", null, e.reason);
              return { next: "slow" as const };
            }
            if (e.code === "protocolMismatch") {
              options.onState("version_mismatch", null, e.reason);
              return { next: "slow" as const };
            }
            options.onState("offline", null, e.reason);
            return { next: "retry" as const };
          }),
        ),
      );

      if (outcome.next === "stop") return;
      if (outcome.next === "slow") {
        held = true;
        yield* Effect.sleep(slowRetry);
        continue;
      }
      held = false;
      yield* Effect.sleep(backoff);
      backoff = Math.min(maxBackoff, backoff * 2);
    }
  });
};
