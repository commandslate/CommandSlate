// Pairing with a computer on the local network with no code carried over
// (env1): finding the ones that share, and the exchange that ends in six
// digits on both screens.
//
// Nothing here is trusted until the operator has compared the digits. The
// TLS session is made with whatever certificate the other end presents, and
// the digits are derived from that certificate and a number each side chose.
// This client commits to its number (sends its hash) before it is shown the
// host's, and shows its own only after, so someone in the middle, holding a
// certificate of their own towards each side, cannot steer the two screens to
// agree: it comes out the same by luck one time in a million. Matching
// digits therefore mean the certificate seen here is the host's own, and it
// is pinned from then on.
import { createHash, randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { connect as tcpConnect } from "node:net";
import { networkInterfaces } from "node:os";
import type { Duplex } from "node:stream";
import { connect as tlsConnect } from "node:tls";

import type { PairedCredentials } from "../engine/connection.ts";
import { controlFrame, FrameReader } from "../engine/frames.ts";
import { certFingerprintSha256, unreachableReason } from "../engine/transport.ts";
import { FRAME_CONTROL, PROTOCOL_VERSION } from "../engine/wire.ts";

/** The engine's LAN listener port, which it also answers discovery on (`DEFAULT_LAN_PORT`). */
export const LAN_PORT = 47221;
/**
 * The datagram hosts answer: `cs-discover-v2` zero-padded to 512 bytes
 * (`discovery_probe` in the engine), so no answer is larger than the probe
 * that asked for it and a probe sent under someone else's address is no
 * amplifier.
 */
export const PROBE = Buffer.concat([Buffer.from("cs-discover-v2"), Buffer.alloc(512 - "cs-discover-v2".length)]);
/** The bare probe a host from before v2 answers; a v2 host ignores it. */
export const LEGACY_PROBE = Buffer.from("cs-discover-v1");
const NONCE_BYTES = 32;
/** The longest the host's operator is waited on (`NEARBY_PAIRING_TTL_MS` in the engine). */
const REVEAL_WAIT_MS = 120_000;

/** A computer that answered discovery. What it says of itself is for show: pairing is what proves it. */
export type NearbyHost = {
  hostName: string;
  host: string;
  port: number;
  fingerprint: string;
  /** Whether its operator has a pairing window open now. */
  pairing: boolean;
};

/** The six digits both screens show, as the engine derives them (`pairing_sas`). */
export function pairingDigits(fingerprint: string, hostNonce: Buffer, clientNonce: Buffer): string {
  const digest = createHash("sha256").update("cs-pair-sas-v1\n").update(fingerprint.toLowerCase()).update("\n").update(hostNonce).update(clientNonce).digest();
  return String(digest.readUInt32BE(0) % 1_000_000).padStart(6, "0");
}

/** A discovery answer as a host, or null when it is not one. */
export function nearbyHostOf(datagram: Buffer, from: string): NearbyHost | null {
  try {
    const said = JSON.parse(datagram.toString("utf8")) as Record<string, unknown>;
    if (said.cs !== "here-v1" || typeof said.port !== "number" || said.port < 1 || said.port > 65535) return null;
    if (typeof said.fingerprint !== "string" || !/^[0-9a-f]{64}$/i.test(said.fingerprint)) return null;
    return {
      hostName: typeof said.hostName === "string" && said.hostName.trim() ? said.hostName.trim().slice(0, 80) : from,
      host: from,
      port: said.port,
      fingerprint: said.fingerprint.toLowerCase(),
      pairing: said.pairing === true,
    };
  } catch {
    return null;
  }
}

/** Every IPv4 network's broadcast address, and the limited one, which some networks carry and some do not. */
export function broadcastAddresses(interfaces = networkInterfaces()): string[] {
  const found = new Set(["255.255.255.255"]);
  for (const list of Object.values(interfaces)) {
    for (const one of list ?? []) {
      if (one.family !== "IPv4" || one.internal) continue;
      const address = one.address.split(".").map(Number);
      const mask = one.netmask.split(".").map(Number);
      if (address.length !== 4 || mask.length !== 4) continue;
      found.add(address.map((part, at) => (part | (~mask[at]! & 0xff)) & 0xff).join("."));
    }
  }
  return [...found];
}

/**
 * Asks the local network who is sharing and gathers the answers for
 * [waitMs]. [targets] are where the probe goes; [port] the listeners' port.
 * Never rejects: a network that carries no broadcast lists nobody.
 */
export function discoverHosts(waitMs = 1_500, port = LAN_PORT, targets: string[] = broadcastAddresses()): Promise<NearbyHost[]> {
  return new Promise((resolve) => {
    const found = new Map<string, NearbyHost>();
    const socket = createSocket({ type: "udp4", reuseAddr: true });
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // Already closed by the error that ended it.
      }
      resolve([...found.values()].sort((a, b) => a.hostName.localeCompare(b.hostName)));
    };
    const timer = setTimeout(finish, waitMs);
    socket.on("error", finish);
    socket.on("message", (datagram, from) => {
      const host = nearbyHostOf(datagram, from.address);
      // One computer answers once per network it is on: its certificate is the same on each.
      if (host && !found.has(host.fingerprint)) found.set(host.fingerprint, host);
    });
    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
      } catch {
        // Unicast targets still work.
      }
      const ask = () => {
        for (const target of targets) {
          socket.send(PROBE, port, target, () => undefined);
          socket.send(LEGACY_PROBE, port, target, () => undefined);
        }
      };
      ask();
      // A second ask covers the datagram a busy network dropped.
      setTimeout(() => !done && ask(), Math.min(400, waitMs / 2));
    });
  });
}

/** An encrypted stream to [host]:[port] under whatever certificate it presents, and that certificate's fingerprint. */
export function openUnpinned(host: string, port: number, timeoutMs = 10_000): Promise<{ stream: Duplex; fingerprint: string }> {
  return new Promise((resolve, reject) => {
    const tcp = tcpConnect(port, host);
    tcp.setNoDelay(true);
    const socket = tlsConnect({ socket: tcp, servername: "commandslate.local", rejectUnauthorized: false, checkServerIdentity: () => undefined });
    const fail = (reason: string) => {
      clearTimeout(timer);
      socket.destroy();
      tcp.destroy();
      reject(new Error(reason));
    };
    const timer = setTimeout(() => fail(`connecting to ${host}:${port} timed out`), timeoutMs);
    tcp.once("error", (e) => fail(unreachableReason(host, port, e)));
    socket.once("error", (e) => fail(`could not reach ${host}:${port}: ${e.message}`));
    socket.once("secureConnect", () => {
      const raw = socket.getPeerCertificate()?.raw;
      if (!raw || raw.length === 0) return fail("that computer presented no certificate");
      clearTimeout(timer);
      socket.removeAllListeners("error");
      resolve({ stream: socket, fingerprint: certFingerprintSha256(raw) });
    });
  });
}

/** A pairing under way: the digits to compare, and what the host's operator decides. */
export type NearbyOffer = {
  digits: string;
  hostName: string;
  expiresAt: number;
  /** Settles when the host's operator answers: the device's credentials, or the refusal. */
  paired: Promise<PairedCredentials>;
  /** Ends it, whatever stage it is at. */
  cancel: () => void;
};

/**
 * Runs the exchange over [stream], an encrypted stream made with the
 * certificate whose fingerprint is [fingerprint], up to the digits. Rejects
 * with the host's reason when it refuses (no pairing window is open, another
 * computer is waiting).
 */
export function beginNearbyPairing(stream: Duplex, fingerprint: string, deviceName: string, timeoutMs = 10_000): Promise<NearbyOffer> {
  const nonce = randomBytes(NONCE_BYTES);
  const reader = new FrameReader();
  const waiting = new Map<number, { resolve: (reply: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  let ended: Error | null = null;
  const end = (why: Error) => {
    if (ended) return;
    ended = why;
    for (const one of waiting.values()) one.reject(why);
    waiting.clear();
    stream.destroy();
  };
  stream.on("data", (chunk: Buffer) => {
    try {
      for (const frame of reader.push(chunk)) {
        if (frame.kind !== FRAME_CONTROL) continue;
        const reply = frame.message as Record<string, unknown>;
        const asked = typeof reply.id === "number" ? waiting.get(reply.id) : undefined;
        if (!asked) continue;
        waiting.delete(reply.id as number);
        if (reply.type === "error") asked.reject(new Error(typeof reply.message === "string" ? reply.message : "pairing was refused"));
        else asked.resolve(reply);
      }
    } catch {
      end(new Error("that computer sent something that is not CommandSlate's"));
    }
  });
  stream.on("error", (e: Error) => end(new Error(`the connection was lost: ${e.message}`)));
  stream.on("end", () => end(new Error("the connection was closed before pairing finished")));
  stream.on("close", () => end(new Error("the connection was closed before pairing finished")));
  let nextId = 1;
  const ask = (body: Record<string, unknown>): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      if (ended) return reject(ended);
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      stream.write(controlFrame({ ...body, id }));
    });

  const challenge = new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("that computer did not answer")), timeoutMs);
    ask({ type: "pairNearby", commit: createHash("sha256").update(nonce).digest("hex"), deviceName, protocolVersion: PROTOCOL_VERSION }).then(
      (reply) => (clearTimeout(timer), resolve(reply)),
      (e: Error) => (clearTimeout(timer), reject(e)),
    );
  });
  return challenge.then(
    (reply) => {
      const hostNonce = typeof reply.hostNonce === "string" && /^[0-9a-f]+$/i.test(reply.hostNonce) ? Buffer.from(reply.hostNonce, "hex") : null;
      if (reply.type !== "pairNearbyChallenge" || typeof reply.requestId !== "string" || hostNonce?.length !== NONCE_BYTES) {
        end(new Error("that computer does not pair this way"));
        throw ended!;
      }
      // The host's operator has as long as the host's request lasts, never
      // longer than ours: a host that never answers is not waited on.
      const said = typeof reply.expiresAt === "number" ? reply.expiresAt - Date.now() : REVEAL_WAIT_MS;
      const waitMs = Math.min(Math.max(said, 0), REVEAL_WAIT_MS) + 5_000;
      const lapse = setTimeout(() => end(new Error("that computer did not answer in time")), waitMs);
      // Only now is this side's number shown: the host's was fixed before it could know it.
      const paired = ask({ type: "pairNearbyReveal", requestId: reply.requestId, nonce: nonce.toString("hex") }).then((answer) => {
        if (answer.type !== "paired" || typeof answer.deviceId !== "string" || typeof answer.deviceToken !== "string") {
          throw new Error(`pairing answered ${String(answer.type)}`);
        }
        return {
          deviceId: answer.deviceId,
          deviceToken: answer.deviceToken,
          hostName: typeof answer.hostName === "string" ? answer.hostName : "Remote host",
          protocolVersion: typeof answer.protocolVersion === "number" ? answer.protocolVersion : PROTOCOL_VERSION,
          capabilities: Array.isArray(answer.capabilities) ? (answer.capabilities as string[]) : [],
        } satisfies PairedCredentials;
      });
      // Read by whoever confirms; an early refusal is theirs to see then, not an unhandled rejection now.
      paired.then(
        () => (clearTimeout(lapse), stream.destroy()),
        () => (clearTimeout(lapse), stream.destroy()),
      );
      return {
        digits: pairingDigits(fingerprint, hostNonce, nonce),
        hostName: typeof reply.hostName === "string" && reply.hostName ? reply.hostName : "Remote host",
        expiresAt: typeof reply.expiresAt === "number" ? reply.expiresAt : Date.now() + 120_000,
        paired,
        cancel: () => end(new Error("pairing was cancelled")),
      };
    },
    (e: Error) => {
      end(e);
      throw e;
    },
  );
}
