// Multi-engine connection manager (env1): holds one live connection per
// environment at the same time (local plus each paired remote host), routes
// every request and PTY input by environmentId, and reconnects remote hosts
// with exponential backoff.
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";

import { Effect, Fiber } from "effect";

import * as Connection from "../engine/connection.ts";
import * as Engine from "../engine/engine.ts";
import type { EngineEvent, RemoteState } from "../engine/engine.ts";
import {
  createTransportRegistry,
  parsePairingCode,
  type Route,
  type TransportRegistry,
} from "../engine/transport.ts";
import type { Reply } from "../engine/wire.ts";
import type { Answer, EnvironmentStatus, NearbyEnvironment, RequestBody, SshTargetRequest, SshTargetStep } from "../shared/bridge.ts";
import type { PairedCredentials } from "../engine/connection.ts";
import { beginNearbyPairing, discoverHosts, openUnpinned, type NearbyHost, type NearbyOffer } from "./nearbyPairing.ts";
import { prepareSshTarget } from "./sshTargets.ts";
import type { EnvironmentsStore, StoredEnvironment } from "./environmentsStore.ts";

export const LOCAL_ENV_ID = "local";

/** A certificate fingerprint as every place compares it: lower case, no colons. */
const normFingerprint = (fingerprint: string): string => fingerprint.toLowerCase().replaceAll(":", "");

export interface EnvironmentManagerOptions {
  readonly store: EnvironmentsStore;
  readonly transports?: TransportRegistry;
  readonly initialBackoffMs?: number;
  readonly maxBackoffMs?: number;
  /** How often a connected host is asked whether it is still there, and how long it has to answer. */
  readonly heartbeatMs?: number;
  readonly heartbeatTimeoutMs?: number;
  /** How a nearby pairing reaches a computer it does not yet trust; a test hands over an in-memory stream. */
  readonly openNearby?: typeof openUnpinned;
  /** How a target is set up over SSH; a test hands over its own. */
  readonly prepareSsh?: typeof prepareSshTarget;
  /** How the computers sharing on the network are found, for a host whose address moved; a test hands over its own. */
  readonly discover?: () => Promise<NearbyHost[]>;
  /** How often a host that is not connected is looked for on the network (0: never on a clock). */
  readonly rediscoverMs?: number;
  /** Passed to each host's supervisor: how long a version or certificate refusal is left before it is tried again. */
  readonly slowRetryMs?: number;
  readonly onEvent: (environmentId: string, event: EngineEvent) => void;
  readonly onChange: (environments: EnvironmentStatus[]) => void;
}

/**
 * A second connection to each paired host, for a listener whose watches must
 * not be the windows': an engine keeps one watch per thread and connection.
 * It is told the hosts by id and name alone; tokens, addresses and
 * certificates stay in the manager.
 */
export interface HostLinks {
  /** The hosts paired now and each space's own pick of where its threads start, by its folder here. */
  readonly onHosts: (hosts: { id: string; name: string }[], spaceDefaults: Record<string, string>) => void;
  /** [environmentId]'s engine on this second connection, or null when it is not there. */
  readonly onEngine: (environmentId: string, engine: Engine.Engine | null) => void;
  readonly onEvent: (environmentId: string, event: EngineEvent) => void;
}

type RemoteRuntime = {
  env: StoredEnvironment;
  state: RemoteState;
  engine: Engine.Engine | null;
  why?: string;
  engineVersion?: string;
  capabilities?: string[];
  lastConnectedAt?: number;
  fiber: Fiber.Fiber<void, never> | null;
  /** The second connection (`HostLinks`), up only while the first is. */
  link: Fiber.Fiber<void, never> | null;
};

export class EnvironmentManager {
  private localEngine: Engine.Engine | null = null;
  private localWhy = "the engine is not connected";
  private readonly remotes = new Map<string, RemoteRuntime>();
  /** Nearby pairings showing their digits, waiting on both operators. */
  private readonly nearby = new Map<string, { offer: NearbyOffer; host: string; port: number; fingerprint: string }>();
  private readonly openNearby: typeof openUnpinned;
  private readonly prepareSsh: typeof prepareSshTarget;
  private readonly store: EnvironmentsStore;
  private readonly transports: TransportRegistry;
  private readonly initialBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly heartbeatMs: number | undefined;
  private readonly heartbeatTimeoutMs: number | undefined;
  private readonly onEvent: (environmentId: string, event: EngineEvent) => void;
  private readonly onChange: (environments: EnvironmentStatus[]) => void;
  private readonly discover: () => Promise<NearbyHost[]>;
  private readonly rediscoverMs: number;
  private readonly slowRetryMs: number | undefined;
  private links: HostLinks | null = null;
  private rediscovering = false;
  private rediscoverTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: EnvironmentManagerOptions) {
    this.discover = options.discover ?? (() => discoverHosts());
    this.rediscoverMs = options.rediscoverMs ?? 60_000;
    this.slowRetryMs = options.slowRetryMs;
    this.store = options.store;
    this.transports = options.transports ?? createTransportRegistry();
    this.initialBackoffMs = options.initialBackoffMs ?? 1_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 30_000;
    this.heartbeatMs = options.heartbeatMs;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs;
    this.onEvent = options.onEvent;
    this.onChange = options.onChange;
    this.openNearby = options.openNearby ?? openUnpinned;
    this.prepareSsh = options.prepareSsh ?? prepareSshTarget;
  }

  /** Starts supervising connections to every previously paired environment. */
  startAll(): void {
    for (const env of this.store.list()) {
      this.startRemote(env);
    }
    this.notify();
    // A host whose address moved while this app ran is found again without the operator.
    if (this.rediscoverMs > 0 && !this.rediscoverTimer) {
      this.rediscoverTimer = setInterval(() => void this.rediscover(), this.rediscoverMs);
      this.rediscoverTimer.unref?.();
    }
  }

  /** Stops all remote supervision fibers (called on app quit). */
  stopAll(): void {
    if (this.rediscoverTimer) clearInterval(this.rediscoverTimer);
    this.rediscoverTimer = null;
    for (const rt of this.remotes.values()) {
      if (rt.fiber) {
        Effect.runFork(Fiber.interrupt(rt.fiber));
        rt.fiber = null;
      }
      this.unlinkHost(rt);
      rt.engine = null;
    }
  }

  /** Holds a second connection to every paired host for [links] until the answer is called. One listener at a time. */
  linkHosts(links: HostLinks): () => void {
    this.links = links;
    this.tellHosts();
    for (const rt of this.remotes.values()) if (rt.engine) this.linkHost(rt);
    return () => {
      if (this.links !== links) return;
      for (const rt of this.remotes.values()) this.unlinkHost(rt);
      this.links = null;
    };
  }

  private linkHost(rt: RemoteRuntime): void {
    const links = this.links;
    const token = links && !rt.link ? this.store.getToken(rt.env.id) : null;
    if (!links || !token) return;
    const { id } = rt.env;
    rt.link = Effect.runFork(
      this.supervise(rt.env, token, {
        onEvent: (event) => links.onEvent(id, event),
        // A state the first connection already told is not told twice; one from a link since dropped is nobody's.
        onState: (_state, engine) => {
          if (this.links === links && this.remotes.get(id) === rt) links.onEngine(id, engine);
        },
      }),
    );
  }

  private unlinkHost(rt: RemoteRuntime): void {
    if (!rt.link) return;
    Effect.runFork(Fiber.interrupt(rt.link));
    rt.link = null;
    this.links?.onEngine(rt.env.id, null);
  }

  private tellHosts(): void {
    this.links?.onHosts(
      this.store.list().map(({ id, name }) => ({ id, name })),
      this.store.spaceDefaults(),
    );
  }

  /** Updates the local engine handle managed by the existing local supervisor. */
  setLocal(engine: Engine.Engine | null, why?: string): void {
    this.localEngine = engine;
    this.localWhy = why ?? "the engine is not connected";
  }

  /** Returns the live status of every paired remote environment. */
  listStatuses(): EnvironmentStatus[] {
    return this.store.list().map((env) => {
      const rt = this.remotes.get(env.id);
      return {
        id: env.id,
        name: env.name,
        deviceId: env.deviceId,
        pinnedCert: env.pinnedCert,
        routes: [...env.routes],
        state: rt?.state ?? "offline",
        why: rt?.why,
        engineVersion: rt?.engineVersion,
        capabilities: rt?.capabilities,
        lastConnectedAt: rt?.lastConnectedAt,
        tokenKeeping: this.store.tokenKeeping(env.id),
      };
    });
  }

  spaceDefaults(): Record<string, string> {
    return this.store.spaceDefaults();
  }

  setSpaceDefault(spaceKey: string, environmentId: string): void {
    this.store.setSpaceDefault(spaceKey, environmentId);
    this.tellHosts();
  }

  /** Routes a wire request to either the local engine or a paired remote environment. */
  async ask(environmentId: string | undefined, body: RequestBody, timeoutMs = 30_000): Promise<Answer> {
    const targetId = !environmentId || environmentId === LOCAL_ENV_ID ? LOCAL_ENV_ID : environmentId;
    let target: Engine.Engine | null = null;
    let offlineReason = this.localWhy;

    if (targetId === LOCAL_ENV_ID) {
      target = this.localEngine;
    } else {
      const rt = this.remotes.get(targetId);
      if (!rt) {
        return { ok: false, reason: `unknown environment "${targetId}"`, code: "unknownEnvironment" };
      }
      target = rt.engine;
      offlineReason = rt.why ?? `${rt.env.name} is offline`;
    }

    if (!target) {
      return { ok: false, reason: offlineReason, code: "offline" };
    }

    return Effect.runPromise(
      target.ask(body as Engine.RequestBody, timeoutMs).pipe(
        Effect.map((reply): Answer => ({ ok: true, reply: reply as Reply })),
        Effect.catch((e) => Effect.succeed<Answer>({ ok: false, reason: e.reason, code: e.code, refusal: e.refusal })),
      ),
    );
  }

  /** Routes PTY input bytes to the right engine. */
  input(environmentId: string | undefined, sessionId: string, data: string | Buffer): void {
    const targetId = !environmentId || environmentId === LOCAL_ENV_ID ? LOCAL_ENV_ID : environmentId;
    const target = targetId === LOCAL_ENV_ID ? this.localEngine : this.remotes.get(targetId)?.engine ?? null;
    if (!target) return;
    Effect.runFork(target.input(sessionId, data));
  }

  /** Redeems a `cs-pair-v1:...` code, saves the device token in the keychain vault, and connects. */
  async pairWithCode(
    code: string,
    customName?: string,
    routeOverride?: Route,
  ): Promise<{ ok: true; environment: EnvironmentStatus } | { ok: false; reason: string; code?: string }> {
    const parsed = parsePairingCode(code);
    if (!parsed) {
      return { ok: false, reason: "That does not look like a valid CommandSlate pairing code.", code: "pairingInvalid" };
    }
    const route: Route = routeOverride ?? { kind: "lan", host: parsed.host, port: parsed.port };
    const transport = this.transports.get(route.kind);
    if (!transport) {
      return { ok: false, reason: `Unsupported transport "${route.kind}".` };
    }

    const result = await Effect.runPromise(
      Effect.scoped(
        Connection.pairRemote(transport, route, parsed.fingerprint, parsed.secret, hostname() || "CommandSlate desktop"),
      ).pipe(
        Effect.map((creds) => ({ ok: true as const, creds })),
        Effect.catch((e) => Effect.succeed({ ok: false as const, reason: e.reason, code: e.code })),
      ),
    );

    if (!result.ok) {
      return result;
    }

    const again = this.pairedAgain(parsed.fingerprint, result.creds, route);
    if (again) return again;
    const id = `env-${randomBytes(6).toString("hex")}`;
    const env: StoredEnvironment = {
      id,
      name: customName?.trim() || result.creds.hostName || parsed.hostName,
      deviceId: result.creds.deviceId,
      pinnedCert: parsed.fingerprint,
      routes: [route],
      addedAt: new Date().toISOString(),
    };
    this.store.add(env, result.creds.deviceToken);
    this.startRemote(env);
    this.notify();
    const status = this.listStatuses().find((s) => s.id === id)!;
    return { ok: true, environment: status };
  }

  /**
   * A computer paired here already (its certificate pinned) and paired again,
   * after its token was revoked or lost: the new token goes on the environment
   * it was, so the spaces mirrored to it, the threads listed from it and the
   * space defaults that name it all keep working. Null for a new computer.
   */
  private pairedAgain(fingerprint: string, creds: PairedCredentials, route: Route): { ok: true; environment: EnvironmentStatus } | null {
    const pin = normFingerprint(fingerprint);
    const existing = this.store.list().find((e) => normFingerprint(e.pinnedCert) === pin);
    if (!existing) return null;
    const updated = this.store.replaceToken(existing.id, creds.deviceId, creds.deviceToken, route);
    if (!updated) return null;
    this.startRemote(updated);
    this.notify();
    return { ok: true, environment: this.listStatuses().find((s) => s.id === updated.id)! };
  }

  /**
   * The computer woke, or its network changed: every host not connected is
   * tried now rather than at the end of its backoff, each one found sharing on
   * the network under its pinned certificate at a new address first moved there.
   */
  async wake(): Promise<void> {
    // Every one not connected is restarted below, at its new address where it has one.
    await this.rediscover(false);
    for (const rt of [...this.remotes.values()]) {
      if (rt.state === "ready" || rt.state === "auth_failed") continue;
      const env = this.store.get(rt.env.id);
      if (env) this.startRemote(env);
    }
    this.notify();
  }

  /**
   * Looks on the local network for each host that is not connected and has a
   * network route: one answering under its pinned certificate at another
   * address (DHCP gave it a new one) has its route moved there and is tried
   * again. The pin is what is matched, so no other computer can take its place.
   */
  private async rediscover(restart = true): Promise<void> {
    if (this.rediscovering) return;
    const lost = [...this.remotes.values()].filter((rt) => rt.state !== "ready" && rt.state !== "auth_failed" && rt.env.routes.some((r) => r.kind === "lan"));
    if (lost.length === 0) return;
    this.rediscovering = true;
    let moved = false;
    try {
      const found = await this.discover().catch((): NearbyHost[] => []);
      for (const rt of lost) {
        const pin = normFingerprint(rt.env.pinnedCert);
        const host = found.find((h) => normFingerprint(h.fingerprint) === pin);
        const lan = rt.env.routes.find((r) => r.kind === "lan");
        if (!host || (lan?.kind === "lan" && lan.host === host.host && lan.port === host.port)) continue;
        const updated = this.store.moveLanRoute(rt.env.id, host.host, host.port);
        // Still the same host's runtime (not removed or restarted meanwhile): it is tried at the new address now.
        if (!updated || this.remotes.get(updated.id) !== rt) continue;
        moved = true;
        if (restart) this.startRemote(updated);
        else rt.env = updated;
      }
    } finally {
      this.rediscovering = false;
    }
    if (moved) this.notify();
  }

  /**
   * Adds a target reached over SSH: sets it up there and pairs through the
   * SSH session (`sshTargets.ts`), reporting each step to [onStep]. A
   * target already paired here (its certificate pinned) only gains the SSH
   * route, so it is reached that way when its network address is not.
   */
  async addSshTarget(
    request: SshTargetRequest,
    customName: string | undefined,
    onStep: (step: SshTargetStep) => void,
  ): Promise<{ ok: true; environment: EnvironmentStatus } | { ok: false; reason: string; code?: string }> {
    const pinned = new Set(this.store.list().map((e) => e.pinnedCert.toLowerCase()));
    const prepared = await this.prepareSsh(request, pinned, onStep);
    if (!prepared.ok) return prepared;
    if (prepared.code) return this.pairWithCode(prepared.code, customName, prepared.route);
    const existing = this.store.list().find((e) => e.pinnedCert.toLowerCase() === prepared.fingerprint);
    const updated = existing && this.store.addRoute(existing.id, prepared.route);
    if (!updated) return { ok: false, reason: "That target is paired already, and its SSH route could not be saved." };
    this.startRemote(updated);
    this.notify();
    return { ok: true, environment: this.listStatuses().find((s) => s.id === updated.id)! };
  }

  /** The computers sharing on the local network now, each marked when it is one already paired. */
  async discoverNearby(waitMs?: number, port?: number, targets?: string[]): Promise<NearbyEnvironment[]> {
    const paired = new Set(this.store.list().map((e) => e.pinnedCert.toLowerCase()));
    const [found, mine] = await Promise.all([discoverHosts(waitMs, port, targets), this.ownFingerprint()]);
    // This computer answers its own probe when it shares: it is not one to pair with.
    return found.filter((h) => h.fingerprint !== mine).map((h) => ({ ...h, alreadyPaired: paired.has(h.fingerprint) }));
  }

  /** The certificate this computer shares under, as discovery spells it, or null when it has none or cannot say. */
  private async ownFingerprint(): Promise<string | null> {
    const said = await this.ask(undefined, { type: "lanStatus" }, 3_000).catch(() => null);
    if (!said?.ok || said.reply.type !== "lanStatus" || !said.reply.fingerprint) return null;
    return said.reply.fingerprint.toLowerCase().replaceAll(":", "");
  }

  /**
   * Starts pairing with the computer at [host]:[port] with no code: answers
   * the six digits to show beside that computer's own. Nothing is stored and
   * the computer is not trusted until `confirmNearbyPairing`.
   */
  async beginNearbyPairing(host: string, port: number): Promise<{ ok: true; pairingId: string; digits: string; hostName: string; expiresAt: number } | { ok: false; reason: string }> {
    // One at a time: the host answers one, and two sets of digits on screen is one too many.
    for (const id of [...this.nearby.keys()]) this.cancelNearbyPairing(id);
    if (typeof host !== "string" || !host.trim() || !Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, reason: "That is not a computer's address." };
    }
    try {
      const { stream, fingerprint } = await this.openNearby(host.trim(), port);
      if (fingerprint.toLowerCase().replaceAll(":", "") === (await this.ownFingerprint())) {
        stream.destroy();
        return { ok: false, reason: "That is this computer. Pair from the other one." };
      }
      const offer = await beginNearbyPairing(stream, fingerprint, hostname() || "CommandSlate desktop");
      const pairingId = `np-${randomBytes(6).toString("hex")}`;
      this.nearby.set(pairingId, { offer, host: host.trim(), port, fingerprint });
      return { ok: true, pairingId, digits: offer.digits, hostName: offer.hostName, expiresAt: offer.expiresAt };
    } catch (e) {
      return { ok: false, reason: (e as Error).message };
    }
  }

  /**
   * The operator says the digits match. Waits for the other computer's
   * operator to approve there, then stores the device token and pins the
   * certificate the digits were derived from.
   */
  async confirmNearbyPairing(pairingId: string, customName?: string): Promise<{ ok: true; environment: EnvironmentStatus } | { ok: false; reason: string; code?: string }> {
    const pending = this.nearby.get(pairingId);
    if (!pending) return { ok: false, reason: "That pairing is no longer under way. Start it again.", code: "pairingInvalid" };
    let creds: PairedCredentials;
    try {
      creds = await pending.offer.paired;
    } catch (e) {
      this.nearby.delete(pairingId);
      return { ok: false, reason: (e as Error).message, code: "pairingInvalid" };
    }
    // Cancelled while the other computer was deciding: its token is not kept.
    if (!this.nearby.delete(pairingId)) return { ok: false, reason: "Pairing was cancelled.", code: "pairingInvalid" };
    const route: Route = { kind: "lan", host: pending.host, port: pending.port };
    const again = this.pairedAgain(pending.fingerprint, creds, route);
    if (again) return again;
    const id = `env-${randomBytes(6).toString("hex")}`;
    const env: StoredEnvironment = {
      id,
      name: customName?.trim() || creds.hostName || pending.offer.hostName,
      deviceId: creds.deviceId,
      pinnedCert: pending.fingerprint,
      routes: [route],
      addedAt: new Date().toISOString(),
    };
    this.store.add(env, creds.deviceToken);
    this.startRemote(env);
    this.notify();
    return { ok: true, environment: this.listStatuses().find((s) => s.id === id)! };
  }

  /** Ends a nearby pairing the operator backed out of, or whose digits did not match. */
  cancelNearbyPairing(pairingId: string): void {
    const pending = this.nearby.get(pairingId);
    if (!pending) return;
    this.nearby.delete(pairingId);
    pending.offer.cancel();
  }

  /** Adds a pre-paired environment directly (used in tests and custom route setups). */
  addPaired(env: StoredEnvironment, deviceToken: string): EnvironmentStatus {
    this.store.add(env, deviceToken);
    this.startRemote(env);
    this.notify();
    return this.listStatuses().find((s) => s.id === env.id)!;
  }

  rename(id: string, name: string): boolean {
    const updated = this.store.rename(id, name);
    if (!updated) return false;
    const rt = this.remotes.get(id);
    if (rt) rt.env = updated;
    this.notify();
    return true;
  }

  remove(id: string): boolean {
    const rt = this.remotes.get(id);
    if (rt) {
      if (rt.fiber) Effect.runFork(Fiber.interrupt(rt.fiber));
      this.unlinkHost(rt);
      this.remotes.delete(id);
    }
    const removed = this.store.remove(id);
    this.notify();
    return removed;
  }

  reconnect(id: string): boolean {
    const env = this.store.get(id);
    if (!env) return false;
    this.startRemote(env);
    this.notify();
    return true;
  }

  private startRemote(env: StoredEnvironment): void {
    const prev = this.remotes.get(env.id);
    if (prev?.fiber) {
      Effect.runFork(Fiber.interrupt(prev.fiber));
    }
    if (prev) this.unlinkHost(prev);
    const token = this.store.getToken(env.id);
    const rt: RemoteRuntime = {
      env,
      state: token ? "connecting" : "auth_failed",
      engine: null,
      why: token ? undefined : "device token missing from keychain; pair again",
      fiber: null,
      link: null,
    };
    this.remotes.set(env.id, rt);
    if (!token) return;

    rt.fiber = Effect.runFork(
      this.supervise(env, token, {
        onEvent: (event) => this.onEvent(env.id, event),
        onState: (state, connected, why) => {
          rt.state = state;
          rt.engine = connected;
          rt.why = why;
          if (connected) {
            rt.engineVersion = connected.welcome.daemonVersion;
            rt.capabilities = connected.welcome.capabilities;
            rt.lastConnectedAt = Date.now();
            this.linkHost(rt);
          } else this.unlinkHost(rt);
          this.notify();
        },
      }),
    );
  }

  /** One connection to [env]'s engine, kept up until its fiber is interrupted. */
  private supervise(env: StoredEnvironment, deviceToken: string, told: Pick<Engine.SuperviseRemoteOptions, "onEvent" | "onState">): Effect.Effect<void> {
    return Engine.superviseRemote({
      routes: env.routes,
      pinnedCert: env.pinnedCert,
      deviceToken,
      transports: this.transports,
      initialBackoffMs: this.initialBackoffMs,
      maxBackoffMs: this.maxBackoffMs,
      heartbeatMs: this.heartbeatMs,
      heartbeatTimeoutMs: this.heartbeatTimeoutMs,
      slowRetryMs: this.slowRetryMs,
      ...told,
    });
  }

  private notify(): void {
    this.onChange(this.listStatuses());
    this.tellHosts();
  }
}
