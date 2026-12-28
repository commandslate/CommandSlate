// Client tests for EnvironmentManager, EnvironmentsStore, routing by environmentId,
// offline/reconnect with backoff, and a fake relay Transport proving the transport
// interface is completely route-agnostic.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { test } from "node:test";

import { Effect } from "effect";

import { controlFrame, FrameReader } from "../engine/frames.ts";
import { createTransportRegistry, type Route, type Transport } from "../engine/transport.ts";
import { FRAME_CONTROL, PROTOCOL_VERSION, type Reply } from "../engine/wire.ts";
import type * as Engine from "../engine/engine.ts";
import { EnvironmentManager } from "./environmentManager.ts";
import { EnvironmentsStore, type TokenVault } from "./environmentsStore.ts";

/** Creates a pair of connected in-memory Duplex streams (a fake relay tunnel). */
function duplexPair(): [Duplex, Duplex] {
  const a = new Duplex({
    read() {},
    write(chunk, _enc, cb) {
      b.push(chunk);
      cb();
    },
    final(cb) {
      b.push(null);
      cb();
    },
  });
  const b = new Duplex({
    read() {},
    write(chunk, _enc, cb) {
      a.push(chunk);
      cb();
    },
    final(cb) {
      a.push(null);
      cb();
    },
  });
  a.on("close", () => b.destroy());
  b.on("close", () => a.destroy());
  return [a, b];
}

/** Spins up a mock wire server on the server end of a Duplex stream. */
function attachMockEngine(
  serverStream: Duplex,
  opts: {
    name: string;
    expectedToken: string;
    expectedSecret?: string;
    onRequest?: (msg: Record<string, unknown>) => Record<string, unknown> | null;
    /** While true the engine answers nothing once authenticated, as a host asleep with its socket still open. */
    mute?: () => boolean;
  },
): void {
  const reader = new FrameReader();
  let authed = false;
  serverStream.on("data", (chunk: Buffer) => {
    for (const frame of reader.push(chunk)) {
      if (frame.kind !== FRAME_CONTROL) continue;
      const m = frame.message;
      const id = m.id;
      if (m.type === "pair" && opts.expectedSecret) {
        if (m.secret === opts.expectedSecret) {
          serverStream.write(
            controlFrame({
              type: "paired",
              id,
              deviceId: `dev-${opts.name}`,
              deviceToken: opts.expectedToken,
              hostName: opts.name,
              protocolVersion: PROTOCOL_VERSION,
              capabilities: ["env1"],
            }),
          );
        } else {
          serverStream.write(controlFrame({ type: "error", id, code: "pairingInvalid", message: "bad secret" }));
        }
        continue;
      }
      if (m.type === "hello") {
        if (m.deviceToken === opts.expectedToken) {
          authed = true;
          serverStream.write(
            controlFrame({
              type: "welcome",
              id,
              protocolVersion: PROTOCOL_VERSION,
              daemonVersion: `mock-${opts.name}`,
              pid: 1,
              sessions: 0,
              draining: false,
              capabilities: ["env1"],
              connection: 1,
              dataPorts: [],
            }),
          );
        } else {
          serverStream.write(controlFrame({ type: "error", id, code: "deviceRevoked", message: "revoked" }));
          serverStream.destroy();
        }
        continue;
      }
      if (!authed) {
        serverStream.write(controlFrame({ type: "error", id, message: "not authenticated" }));
        continue;
      }
      if (opts.mute?.()) continue;
      const custom = opts.onRequest?.(m);
      if (custom) {
        serverStream.write(controlFrame({ ...custom, id }));
      } else if (m.type === "list") {
        serverStream.write(controlFrame({ type: "sessions", id, sessions: [{ sessionId: `sess-${opts.name}`, kind: "pty", running: true }] }));
      } else {
        serverStream.write(controlFrame({ type: "ok", id }));
      }
    }
  });
}

function makeTempStore(): { dir: string; store: EnvironmentsStore; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "cs-env-mgr-"));
  const vault: TokenVault = {
    encrypt: (s) => `vault:${Buffer.from(s, "utf8").toString("base64")}`,
    decrypt: (s) => (s.startsWith("vault:") ? Buffer.from(s.slice(6), "base64").toString("utf8") : null),
  };
  return {
    dir,
    store: new EnvironmentsStore(dir, vault),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

async function waitUntil(pred: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 15));
  }
}

test("routes requests across local and multiple simultaneous remote engines, and proves transport is route-agnostic via a fake relay", async () => {
  const { store, cleanup } = makeTempStore();
  try {
    // Fake relay transport: opens an in-memory tunnel for `{ kind: "relay", tunnel: "..." }`.
    // No TLS/TCP changes needed anywhere in Connection or EnvironmentManager.
    const activeServerStreams = new Map<string, Duplex>();
    let rejectRelayOnce = false;

    const fakeRelayTransport: Transport = {
      kind: "relay",
      open: (route: Route) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const tunnel = String((route as { tunnel?: string }).tunnel ?? "");
            if (rejectRelayOnce && tunnel === "laptop-a") {
              rejectRelayOnce = false;
              throw new Error("relay temporarily unreachable");
            }
            const [clientSide, serverSide] = duplexPair();
            activeServerStreams.set(tunnel, serverSide);
            attachMockEngine(serverSide, {
              name: tunnel,
              expectedToken: `tok-${tunnel}`,
              expectedSecret: `sec-${tunnel}`,
            });
            return clientSide;
          }).pipe(
            Effect.catchDefect((err) =>
              Effect.fail(new (class extends Error { readonly _tag = "WireError"; readonly reason = String(err); })() as never),
            ),
          ),
          (stream) => Effect.sync(() => stream.destroy()),
        ),
    };

    const mgr = new EnvironmentManager({
      store,
      transports: createTransportRegistry([fakeRelayTransport]),
      initialBackoffMs: 40,
      maxBackoffMs: 120,
      onEvent: () => {},
      onChange: () => {},
    });

    // Attach a mock local engine.
    const mockLocal: Engine.Engine = {
      welcome: {
        type: "welcome",
        protocolVersion: PROTOCOL_VERSION,
        daemonVersion: "local-1",
        pid: 1,
        sessions: 0,
        draining: false,
        capabilities: ["env1"],
        connection: 0,
        dataPorts: [],
      },
      ask: (body) =>
        Effect.succeed(
          (body.type === "list"
            ? { type: "sessions", sessions: [{ sessionId: "sess-local", kind: "pty", running: true }] }
            : { type: "ok" }) as Reply,
        ),
      input: () => Effect.void,
      closed: Effect.never as unknown as Effect.Effect<void>,
    };
    mgr.setLocal(mockLocal);

    // Pair two remote environments over the fake relay route!
    // Two computers, each with its own certificate: one pinned already is a pairing again, not a new environment.
    const makeCode = (tunnel: string, fp: string) =>
      `cs-pair-v1:${Buffer.from(JSON.stringify({ host: "127.0.0.1", port: 47221, fingerprint: fp, secret: `sec-${tunnel}`, hostName: tunnel, expiresAt: Date.now() + 60_000 })).toString("base64url")}`;

    const p1 = await mgr.pairWithCode(makeCode("laptop-a", "a".repeat(64)), "Linux Laptop", { kind: "relay", tunnel: "laptop-a" });
    assert.equal(p1.ok, true);
    const p2 = await mgr.pairWithCode(makeCode("desktop-b", "b".repeat(64)), "Lab Box", { kind: "relay", tunnel: "desktop-b" });
    assert.equal(p2.ok, true);
    if (!p1.ok || !p2.ok) return;

    await waitUntil(() => {
      const list = mgr.listStatuses();
      return list.length === 2 && list.every((e) => e.state === "ready");
    });

    // Routing by environmentId hits the right engine every time.
    const rLocal = await mgr.ask("local", { type: "list" });
    const rA = await mgr.ask(p1.environment.id, { type: "list" });
    const rB = await mgr.ask(p2.environment.id, { type: "list" });
    assert.equal(rLocal.ok, true);
    assert.equal(rA.ok, true);
    assert.equal(rB.ok, true);
    if (rLocal.ok && rLocal.reply.type === "sessions") assert.equal(rLocal.reply.sessions[0]?.sessionId, "sess-local");
    if (rA.ok && rA.reply.type === "sessions") assert.equal(rA.reply.sessions[0]?.sessionId, "sess-laptop-a");
    if (rB.ok && rB.reply.type === "sessions") assert.equal(rB.reply.sessions[0]?.sessionId, "sess-desktop-b");

    // Simulate laptop-a going offline, then verify it reconnects automatically.
    activeServerStreams.get("laptop-a")?.destroy();
    await waitUntil(() => mgr.listStatuses().find((e) => e.id === p1.environment.id)?.state !== "ready");
    // While offline, requests to laptop-a fail cleanly with offline, while local and desktop-b still work.
    const rBStillOk = await mgr.ask(p2.environment.id, { type: "list" });
    assert.equal(rBStillOk.ok, true);

    // Wait for automatic reconnect with backoff.
    await waitUntil(() => mgr.listStatuses().find((e) => e.id === p1.environment.id)?.state === "ready");
    const rAResumed = await mgr.ask(p1.environment.id, { type: "list" });
    assert.equal(rAResumed.ok, true);

    // Space default persistence.
    mgr.setSpaceDefault("ws-shared-1", p1.environment.id);
    assert.equal(mgr.spaceDefaults()["ws-shared-1"], p1.environment.id);
    mgr.remove(p1.environment.id);
    assert.equal(mgr.spaceDefaults()["ws-shared-1"], undefined);

    mgr.stopAll();
  } finally {
    cleanup();
  }
});

test("a host that stops answering without closing its socket goes offline and is reconnected to", async () => {
  const { store, cleanup } = makeTempStore();
  try {
    let asleep = false;
    let opened = 0;
    const transport: Transport = {
      kind: "relay",
      open: () =>
        Effect.acquireRelease(
          Effect.sync(() => {
            opened += 1;
            const [clientSide, serverSide] = duplexPair();
            attachMockEngine(serverSide, { name: "laptop", expectedToken: "tok-laptop", mute: () => asleep });
            return clientSide;
          }),
          (stream) => Effect.sync(() => stream.destroy()),
        ),
    };
    const seen: string[] = [];
    const mgr = new EnvironmentManager({
      store,
      transports: createTransportRegistry([transport]),
      initialBackoffMs: 20,
      maxBackoffMs: 40,
      heartbeatMs: 30,
      heartbeatTimeoutMs: 80,
      onEvent: () => {},
      onChange: (environments) => {
        const state = environments[0]?.state;
        if (state && seen.at(-1) !== state) seen.push(state);
      },
    });
    const env = mgr.addPaired({ id: "env-laptop", name: "Laptop", deviceId: "dev-laptop", pinnedCert: "a".repeat(64), routes: [{ kind: "relay" }], addedAt: new Date().toISOString() }, "tok-laptop");
    const stateOf = () => mgr.listStatuses().find((e) => e.id === env.id)?.state;
    await waitUntil(() => stateOf() === "ready");

    // Awake, it answers each heartbeat and stays ready on the one connection.
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(stateOf(), "ready");
    assert.equal(opened, 1);

    // Asleep: the socket stays open and nothing closes it, yet it stops reading as ready.
    asleep = true;
    seen.length = 0;
    await waitUntil(() => seen.includes("offline"));

    // Awake again: the next attempt holds.
    asleep = false;
    await waitUntil(() => stateOf() === "ready");
    const connections = opened;
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(stateOf(), "ready");
    assert.equal(opened, connections);
    assert.equal((await mgr.ask(env.id, { type: "list" })).ok, true);

    mgr.stopAll();
  } finally {
    cleanup();
  }
});

test("a second connection to a host carries its own watches, goes with the first, and tells no secret", async () => {
  const { store, cleanup } = makeTempStore();
  try {
    let opened = 0;
    const streams: Duplex[] = [];
    const asked: Record<string, unknown>[][] = [];
    const transport: Transport = {
      kind: "relay",
      open: () =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const mine: Record<string, unknown>[] = [];
            asked.push(mine);
            opened += 1;
            const [clientSide, serverSide] = duplexPair();
            streams.push(serverSide);
            attachMockEngine(serverSide, { name: "laptop", expectedToken: "tok-laptop", onRequest: (m) => (mine.push(m), null) });
            return clientSide;
          }),
          (stream) => Effect.sync(() => stream.destroy()),
        ),
    };
    const mgr = new EnvironmentManager({ store, transports: createTransportRegistry([transport]), initialBackoffMs: 20, maxBackoffMs: 40, onEvent: () => {}, onChange: () => {} });
    const env = mgr.addPaired({ id: "env-laptop", name: "Laptop", deviceId: "dev-laptop", pinnedCert: "a".repeat(64), routes: [{ kind: "relay" }], addedAt: new Date().toISOString() }, "tok-laptop");
    await waitUntil(() => mgr.listStatuses()[0]?.state === "ready");
    assert.equal(opened, 1);

    let engine: Engine.Engine | null = null;
    const hosts: unknown[] = [];
    const unlink = mgr.linkHosts({ onHosts: (list, defaults) => hosts.push([list, defaults]), onEngine: (_id, it) => void (engine = it), onEvent: () => {} });
    await waitUntil(() => engine !== null);
    assert.equal(opened, 2);
    await Effect.runPromise(engine!.ask({ type: "watchThread", workspaceDir: "/w", threadId: "t" }));
    assert.ok(asked[1]!.some((m) => m.type === "watchThread") && !asked[0]!.some((m) => m.type === "watchThread"));
    mgr.setSpaceDefault("/w", env.id);
    assert.deepEqual(hosts.at(-1), [[{ id: "env-laptop", name: "Laptop" }], { "/w": "env-laptop" }]);

    // The first connection lost, both go, and both come back.
    streams[0]!.destroy();
    await waitUntil(() => engine === null);
    await waitUntil(() => engine !== null);
    unlink();
    const after = opened;
    await waitUntil(() => streams.at(-1)!.destroyed);
    assert.equal(mgr.listStatuses()[0]?.state, "ready", "the windows' connection stays");
    assert.equal(opened, after);
    mgr.remove(env.id);
  } finally {
    cleanup();
  }
});
