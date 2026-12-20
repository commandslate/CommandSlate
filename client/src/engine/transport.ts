// Route-agnostic transport interface for remote cs-engine connections (env1).
// `lan` is direct TCP + end-to-end TLS with a pinned cert; `ssh` carries the
// exact same TLS session through `ssh -W`, and a future relay would too.
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { connect as tcpConnect } from "node:net";
import { Duplex } from "node:stream";
import { connect as tlsConnect } from "node:tls";

import { Effect, Scope } from "effect";

import { pairingCodeOf } from "../shared/pairingLink.ts";
import { WireError } from "./connection.ts";

export type LanRoute = {
  readonly kind: "lan";
  readonly host: string;
  readonly port: number;
};

export type Route = LanRoute | SshRoute | { readonly kind: string; readonly [key: string]: unknown };

export interface TransportOpenOptions {
  readonly pinnedCert: string;
  readonly timeoutMs?: number;
}

/**
 * A route-specific transport that yields an end-to-end encrypted,
 * certificate-pinned Duplex stream ready for the engine wire protocol.
 */
export interface Transport {
  readonly kind: string;
  readonly open: (route: Route, options: TransportOpenOptions) => Effect.Effect<Duplex, WireError, Scope.Scope>;
}

/** SHA-256 hex digest of a DER-encoded X.509 certificate. */
export function certFingerprintSha256(der: Buffer): string {
  return createHash("sha256").update(der).digest("hex");
}

/** Constant-time comparison of two hex certificate fingerprints. */
export function fingerprintsMatch(actual: string, expected: string): boolean {
  const a = Buffer.from(actual.trim().toLowerCase(), "utf8");
  const b = Buffer.from(expected.trim().toLowerCase(), "utf8");
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

/**
 * Wraps any underlying byte stream (TCP socket or relay tunnel) in TLS and
 * pins the peer's exact SHA-256 certificate fingerprint. Refuses any changed
 * or mismatched certificate.
 */
export const wrapPinnedTls = (
  baseStream: Duplex,
  pinnedCert: string,
  timeoutMs = 10_000,
): Effect.Effect<Duplex, WireError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.callback<Duplex, WireError>((resume) => {
      let settled = false;
      const done = (eff: Effect.Effect<Duplex, WireError>) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resume(eff);
      };

      const tlsSocket = tlsConnect({
        socket: baseStream as unknown as import("node:net").Socket,
        servername: "commandslate.local",
        rejectUnauthorized: false,
        checkServerIdentity: () => undefined,
      });

      const timer = setTimeout(() => {
        tlsSocket.destroy();
        done(new WireError({ reason: `TLS handshake timed out after ${timeoutMs} ms`, code: "timeout" }));
      }, timeoutMs);

      tlsSocket.once("secureConnect", () => {
        const peer = tlsSocket.getPeerCertificate();
        if (!peer || !peer.raw || peer.raw.length === 0) {
          tlsSocket.destroy();
          done(new WireError({ reason: "remote host presented no TLS certificate", code: "cert_mismatch" }));
          return;
        }
        const actual = certFingerprintSha256(peer.raw);
        if (!fingerprintsMatch(actual, pinnedCert)) {
          tlsSocket.destroy();
          done(
            new WireError({
              reason: `TLS certificate fingerprint mismatch (expected ${pinnedCert.slice(0, 12)}…, got ${actual.slice(0, 12)}…)`,
              code: "cert_mismatch",
            }),
          );
          return;
        }
        done(Effect.succeed(tlsSocket));
      });

      // Stays on: destroying a stream that is not a real socket raises a second error.
      tlsSocket.on("error", (err) => {
        tlsSocket.destroy();
        done(new WireError({ reason: `TLS connect failed: ${err.message}` }));
      });
    }),
    (stream) => Effect.sync(() => stream.destroy()),
  );

/** Direct LAN TCP + end-to-end pinned TLS transport. */
export const lanTransport: Transport = {
  kind: "lan",
  open: (route, options) =>
    Effect.gen(function* () {
      if (route.kind !== "lan" || typeof route.host !== "string" || typeof route.port !== "number") {
        return yield* new WireError({ reason: "invalid LAN route" });
      }
      const host = route.host;
      const port = route.port;
      const timeoutMs = options.timeoutMs ?? 10_000;
      const tcp = yield* Effect.acquireRelease(
        Effect.callback<Duplex, WireError>((resume) => {
          let settled = false;
          const done = (eff: Effect.Effect<Duplex, WireError>) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resume(eff);
          };
          const socket = tcpConnect(port, host);
          socket.setNoDelay(true);
          // A host that sleeps or leaves the network sends no FIN: the OS's
          // probes end the socket then, under the supervisor's own heartbeat.
          socket.setKeepAlive(true, 10_000);
          const timer = setTimeout(() => {
            socket.destroy();
            done(new WireError({ reason: `connect to ${host}:${port} timed out`, code: "timeout" }));
          }, timeoutMs);
          socket.once("connect", () => done(Effect.succeed(socket)));
          socket.once("error", (err) => done(new WireError({ reason: unreachableReason(host, port, err) })));
        }),
        (socket) => Effect.sync(() => socket.destroy()),
      );
      return yield* wrapPinnedTls(tcp, options.pinnedCert, timeoutMs);
    }),
};

/**
 * Why a computer on the network could not be reached, in words that say what
 * to do. macOS answers "no route to host" at once when the app has not been
 * allowed onto the local network, which reads like a network fault and is a
 * switch in System Settings.
 */
export function unreachableReason(host: string, port: number, err: Error, platform: string = process.platform): string {
  const code = (err as NodeJS.ErrnoException).code;
  if (platform === "darwin" && code === "EHOSTUNREACH") {
    return `macOS is not letting CommandSlate reach ${host}. On this Mac, turn on CommandSlate under System Settings > Privacy & Security > Local Network, then try again. If it is already on, turn it off and on.`;
  }
  if (code === "ECONNREFUSED") return `${host} answered, and nothing is sharing on port ${port} there. Turn on sharing on that computer.`;
  return `could not reach ${host}:${port}: ${err.message}`;
}

/**
 * A target reached over SSH: `ssh -W` carries the bytes to the target's own
 * loopback, where its sharing listener is, and the pinned TLS session runs
 * inside that as on a LAN. SSH is only the road: the device token and the
 * certificate pin are what let this computer in.
 */
export type SshRoute = {
  readonly kind: "ssh";
  /** `user@host`, `host` or a `Host` alias from ~/.ssh/config. */
  readonly destination: string;
  /** The SSH port, when it is not the destination's own. */
  readonly sshPort?: number;
  /** The sharing listener's port on the target. */
  readonly port: number;
};

/** A destination `ssh` takes as one: never an option, never a second word. */
export function validSshDestination(destination: string): boolean {
  return /^[A-Za-z0-9_.@%:[\]-]+$/.test(destination) && !destination.startsWith("-") && destination.length <= 255;
}

/**
 * The options every SSH call to a target takes: never a prompt (a key, the
 * agent or the config's own settings sign in), a known host checked, a new
 * one remembered on first contact (as `ssh` itself offers), and a dead link
 * noticed within about 45 seconds.
 */
export function sshOptions(sshPort?: number): string[] {
  const args = ["-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"];
  if (sshPort) args.push("-p", String(sshPort));
  return args;
}

/** What `ssh` said on stderr, as the reason it failed, in words that say what to do. */
export function sshFailureReason(destination: string, stderr: string): string {
  const said = stderr
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("Warning: Permanently added"))
    .join(" ");
  if (/Permission denied/i.test(said)) {
    return `${destination} refused the SSH sign-in. CommandSlate signs in without asking, so the key has to be in ssh-agent or named in ~/.ssh/config, and accepted by ${destination}.`;
  }
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(said)) {
    return `${destination}'s SSH host key is not the one on record in ~/.ssh/known_hosts. Check it with ssh ${destination} in a terminal before trying again.`;
  }
  if (/Could not resolve hostname/i.test(said)) return `${destination} could not be found. Check the name, or add it to ~/.ssh/config.`;
  if (/Connection refused/i.test(said)) return `${destination} is not accepting SSH connections.`;
  if (/timed out/i.test(said)) return `${destination} did not answer over SSH.`;
  if (/channel .*open failed|connect failed/i.test(said)) return `${destination} answered over SSH, but nothing is sharing there. Turn on sharing on that computer.`;
  return said ? `SSH to ${destination} failed: ${said}` : `SSH to ${destination} ended before CommandSlate there answered.`;
}

/** The target's sharing listener over `ssh -W`, with pinned TLS inside. */
export const sshTransport: Transport = {
  kind: "ssh",
  open: (route, options) =>
    Effect.gen(function* () {
      const r = route as Partial<SshRoute>;
      if (r.kind !== "ssh" || typeof r.destination !== "string" || !validSshDestination(r.destination) || typeof r.port !== "number") {
        return yield* new WireError({ reason: "invalid SSH route" });
      }
      const destination = r.destination;
      const args = [...sshOptions(typeof r.sshPort === "number" ? r.sshPort : undefined), "-W", `127.0.0.1:${r.port}`, "--", destination];
      const child = yield* Effect.acquireRelease(
        Effect.callback<ChildProcessWithoutNullStreams, WireError>((resume) => {
          const proc = spawn("ssh", args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
          proc.once("spawn", () => resume(Effect.succeed(proc)));
          proc.once("error", (err) => resume(Effect.fail(new WireError({ reason: `could not run ssh: ${err.message}` }))));
        }),
        (proc) => Effect.sync(() => proc.kill()),
      );
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 4096) stderr += chunk.toString("utf8");
      });
      const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
      // The child going away ends the stream, so the supervisor sees a closed connection and reconnects.
      child.once("exit", () => stream.destroy());
      return yield* wrapPinnedTls(stream, options.pinnedCert, options.timeoutMs ?? 20_000).pipe(
        Effect.mapError((e) => (e.code === "cert_mismatch" || !stderr.trim() ? e : new WireError({ reason: sshFailureReason(destination, stderr), code: e.code }))),
      );
    }),
};

export interface TransportRegistry {
  readonly get: (kind: string) => Transport | undefined;
}

export function createTransportRegistry(transports: readonly Transport[] = [lanTransport, sshTransport]): TransportRegistry {
  const byKind = new Map(transports.map((t) => [t.kind, t]));
  return { get: (kind) => byKind.get(kind) };
}

export type ParsedPairingCode = {
  readonly host: string;
  readonly port: number;
  readonly fingerprint: string;
  readonly secret: string;
  readonly hostName: string;
  readonly expiresAt: number;
};

const PAIRING_PREFIX = "cs-pair-v1:";

/** Parses a `cs-pair-v1:<base64url>` pairing code copied from Settings > Environments, or the link that carries one. */
export function parsePairingCode(raw: string): ParsedPairingCode | null {
  // The link that carries a code (`commandslate://pair?code=...`) is read as the code.
  const trimmed = pairingCodeOf(raw) ?? "";
  if (!trimmed.startsWith(PAIRING_PREFIX)) return null;
  try {
    const jsonText = Buffer.from(trimmed.slice(PAIRING_PREFIX.length), "base64url").toString("utf8");
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    if (
      typeof parsed.host !== "string" ||
      !parsed.host ||
      typeof parsed.port !== "number" ||
      parsed.port < 1 ||
      parsed.port > 65535 ||
      typeof parsed.fingerprint !== "string" ||
      parsed.fingerprint.length !== 64 ||
      typeof parsed.secret !== "string" ||
      !parsed.secret
    ) {
      return null;
    }
    return {
      host: parsed.host,
      port: parsed.port,
      fingerprint: parsed.fingerprint.toLowerCase(),
      secret: parsed.secret,
      hostName: typeof parsed.hostName === "string" && parsed.hostName ? parsed.hostName : parsed.host,
      expiresAt: typeof parsed.expiresAt === "number" ? parsed.expiresAt : 0,
    };
  } catch {
    return null;
  }
}
