// Pairing with a nearby computer by matching digits (env1): the digits, the
// discovery answers, and the exchange against a host that follows the
// engine's side of it.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { Duplex } from "node:stream";
import { test } from "node:test";

import { controlFrame, FrameReader } from "../engine/frames.ts";
import { unreachableReason } from "../engine/transport.ts";
import { FRAME_CONTROL } from "../engine/wire.ts";
import { beginNearbyPairing, broadcastAddresses, discoverHosts, LEGACY_PROBE, nearbyHostOf, pairingDigits, PROBE } from "./nearbyPairing.ts";

/** Two ends of one in-memory stream. */
function duplexPair(): [Duplex, Duplex] {
  const make = (other: () => Duplex): Duplex =>
    new Duplex({
      read() {},
      write(chunk, _enc, cb) {
        other().push(chunk);
        cb();
      },
      final(cb) {
        other().push(null);
        cb();
      },
      destroy(err, cb) {
        const peer = other();
        if (!peer.destroyed) peer.push(null);
        cb(err);
      },
    });
  const a: Duplex = make(() => b);
  const b: Duplex = make(() => a);
  return [a, b];
}

/**
 * The engine's side of the exchange on [stream], for a host whose
 * certificate is [fingerprint]: answers the digits it would show, once the
 * client has shown its number, and [decide] answers the waiting request.
 */
function fakeHost(stream: Duplex, fingerprint: string, over: { hostNonce?: Buffer } = {}) {
  const reader = new FrameReader();
  const hostNonce = over.hostNonce ?? randomBytes(32);
  let commit = "";
  let revealId: unknown = null;
  let shown: (digits: string | null) => void = () => undefined;
  const digits = new Promise<string | null>((resolve) => (shown = resolve));
  const order: string[] = [];
  stream.on("data", (chunk: Buffer) => {
    for (const frame of reader.push(chunk)) {
      if (frame.kind !== FRAME_CONTROL) continue;
      const m = frame.message as Record<string, unknown>;
      order.push(String(m.type));
      if (m.type === "pairNearby") {
        commit = String(m.commit);
        stream.write(controlFrame({ type: "pairNearbyChallenge", id: m.id, requestId: "pr-1", hostNonce: hostNonce.toString("hex"), hostName: "Laptop", expiresAt: 5 }));
      } else if (m.type === "pairNearbyReveal") {
        const nonce = Buffer.from(String(m.nonce), "hex");
        revealId = m.id;
        // As the engine does: only the number committed to is taken.
        shown(createHash("sha256").update(nonce).digest("hex") === commit ? pairingDigits(fingerprint, hostNonce, nonce) : null);
      }
    }
  });
  return {
    digits,
    order,
    approve: () => stream.write(controlFrame({ type: "paired", id: revealId, deviceId: "dev-1", deviceToken: "csd_token", hostName: "Laptop", protocolVersion: 1, capabilities: ["env1"] })),
    refuse: () => stream.write(controlFrame({ type: "error", id: revealId, code: "pairingInvalid", message: "pairing was refused on that computer" })),
  };
}

test("the digits are the engine's for the same certificate and numbers", () => {
  // The same vector as `nearby_pairing_digits_agree_only_for_the_same_certificate_and_numbers` in the engine.
  assert.equal(pairingDigits("ab12", Buffer.alloc(32, 7), Buffer.alloc(32, 9)), "867816");
  assert.equal(pairingDigits("AB12", Buffer.alloc(32, 7), Buffer.alloc(32, 9)), "867816");
  assert.notEqual(pairingDigits("ab13", Buffer.alloc(32, 7), Buffer.alloc(32, 9)), "867816");
  assert.notEqual(pairingDigits("ab12", Buffer.alloc(32, 9), Buffer.alloc(32, 7)), "867816");
});

test("both screens show the same digits, and the token comes only with the host's yes", async () => {
  const [mine, theirs] = duplexPair();
  const host = fakeHost(theirs, "f".repeat(64));
  const offer = await beginNearbyPairing(mine, "f".repeat(64), "Work MacBook");
  assert.equal(offer.hostName, "Laptop");
  assert.match(offer.digits, /^\d{6}$/);
  assert.equal(await host.digits, offer.digits);
  // The number was committed to before the host's was seen, and shown after.
  assert.deepEqual(host.order, ["pairNearby", "pairNearbyReveal"]);
  let settled = false;
  void offer.paired.then(() => (settled = true));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(settled, false, "nothing is granted while the host's operator has not answered");
  host.approve();
  assert.deepEqual(await offer.paired, { deviceId: "dev-1", deviceToken: "csd_token", hostName: "Laptop", protocolVersion: 1, capabilities: ["env1"] });
});

test("someone in the middle leaves the two screens showing different digits", async () => {
  // The client's session is with the intruder's certificate, the host's with its own.
  const [mine, theirs] = duplexPair();
  const hostNonce = randomBytes(32);
  const intruder = fakeHost(theirs, "a".repeat(64), { hostNonce });
  const offer = await beginNearbyPairing(mine, "b".repeat(64), "Work MacBook");
  assert.notEqual(await intruder.digits, offer.digits);
  offer.cancel();
  await assert.rejects(offer.paired, /cancelled/);
});

test("a refusal on the host, or a host that goes, ends the pairing with its reason", async () => {
  const [mine, theirs] = duplexPair();
  const host = fakeHost(theirs, "c".repeat(64));
  const offer = await beginNearbyPairing(mine, "c".repeat(64), "Work MacBook");
  await host.digits;
  host.refuse();
  await assert.rejects(offer.paired, /refused on that computer/);

  const [mine2, theirs2] = duplexPair();
  const host2 = fakeHost(theirs2, "c".repeat(64));
  const offer2 = await beginNearbyPairing(mine2, "c".repeat(64), "Work MacBook");
  await host2.digits;
  theirs2.destroy();
  await assert.rejects(offer2.paired, /closed before pairing finished|lost/);
});

test("a host with no pairing window open refuses at the start", async () => {
  const [mine, theirs] = duplexPair();
  const reader = new FrameReader();
  theirs.on("data", (chunk: Buffer) => {
    for (const frame of reader.push(chunk)) {
      if (frame.kind === FRAME_CONTROL) theirs.write(controlFrame({ type: "error", id: (frame.message as { id: unknown }).id, code: "pairingInvalid", message: "this computer is not accepting pairing right now" }));
    }
  });
  await assert.rejects(beginNearbyPairing(mine, "d".repeat(64), "Work MacBook"), /not accepting pairing/);
});

test("a host's number of the wrong length is not paired with", async () => {
  const [mine, theirs] = duplexPair();
  fakeHost(theirs, "e".repeat(64), { hostNonce: Buffer.alloc(8, 1) });
  await assert.rejects(beginNearbyPairing(mine, "e".repeat(64), "Work MacBook"), /does not pair this way/);
});

test("only a discovery answer is read as a host", () => {
  const fingerprint = "AB".repeat(32);
  const said = (over: Record<string, unknown>) => Buffer.from(JSON.stringify({ cs: "here-v1", hostName: " Laptop ", port: 47221, fingerprint, pairing: true, ...over }));
  assert.deepEqual(nearbyHostOf(said({}), "192.168.1.20"), { hostName: "Laptop", host: "192.168.1.20", port: 47221, fingerprint: fingerprint.toLowerCase(), pairing: true });
  // The address is where the answer came from, never one the answer names.
  assert.equal(nearbyHostOf(said({ host: "10.9.9.9" }), "192.168.1.20")?.host, "192.168.1.20");
  assert.equal(nearbyHostOf(said({ hostName: "" }), "192.168.1.20")?.hostName, "192.168.1.20");
  assert.equal(nearbyHostOf(said({ pairing: "yes" }), "192.168.1.20")?.pairing, false);
  assert.equal(nearbyHostOf(said({ cs: "other" }), "192.168.1.20"), null);
  assert.equal(nearbyHostOf(said({ port: 0 }), "192.168.1.20"), null);
  assert.equal(nearbyHostOf(said({ fingerprint: "short" }), "192.168.1.20"), null);
  assert.equal(nearbyHostOf(Buffer.from("not json"), "192.168.1.20"), null);
});

test("each network's broadcast address is asked, and no loopback or IPv6 one", () => {
  const v4 = (address: string, netmask: string, internal = false) => ({ address, netmask, family: "IPv4" as const, mac: "", internal, cidr: null });
  const found = broadcastAddresses({
    en0: [v4("192.168.1.20", "255.255.255.0"), { address: "fe80::1", netmask: "ffff::", family: "IPv6", mac: "", internal: false, cidr: null, scopeid: 1 }],
    en1: [v4("10.4.5.6", "255.255.0.0")],
    lo0: [v4("127.0.0.1", "255.0.0.0", true)],
  });
  assert.deepEqual(found.sort(), ["10.4.255.255", "192.168.1.255", "255.255.255.255"]);
});

test("discovery lists the hosts that answer, one per certificate", async () => {
  const answerer = createSocket("udp4");
  await new Promise<void>((resolve) => answerer.bind(0, "127.0.0.1", resolve));
  const port = answerer.address().port;
  const probes: Buffer[] = [];
  answerer.on("message", (datagram, from) => {
    probes.push(datagram);
    const here = JSON.stringify({ cs: "here-v1", hostName: "Laptop", port: 47221, fingerprint: "1".repeat(64), pairing: true });
    // Twice, as a computer on two networks answers, and once with something else.
    answerer.send(here, from.port, from.address);
    answerer.send(here, from.port, from.address);
    answerer.send("noise", from.port, from.address);
  });
  try {
    const hosts = await discoverHosts(400, port, ["127.0.0.1"]);
    assert.deepEqual(hosts, [{ hostName: "Laptop", host: "127.0.0.1", port: 47221, fingerprint: "1".repeat(64), pairing: true }]);
    // The padded probe a host answers no larger than, and the bare one a host from before it still answers.
    assert.ok(probes.every((p) => p.equals(PROBE) || p.equals(LEGACY_PROBE)));
    assert.ok(probes.some((p) => p.equals(PROBE)) && probes.some((p) => p.equals(LEGACY_PROBE)));
    assert.equal(PROBE.length, 512);
    assert.ok(PROBE.subarray(0, 14).equals(Buffer.from("cs-discover-v2")) && PROBE.subarray(14).every((b) => b === 0));
    // Nobody answering is an empty list, not an error.
    assert.deepEqual(await discoverHosts(150, port, []), []);
  } finally {
    answerer.close();
  }
});

test("a Mac kept off the local network is told which switch, not given a network error", () => {
  const blocked = Object.assign(new Error("connect EHOSTUNREACH 192.168.0.193:47221 - Local (192.168.0.232:51988)"), { code: "EHOSTUNREACH" });
  assert.match(unreachableReason("192.168.0.193", 47221, blocked, "darwin"), /Privacy & Security > Local Network/);
  // Elsewhere "no route" is the network's own answer, and is said as it came.
  assert.match(unreachableReason("192.168.0.193", 47221, blocked, "linux"), /^could not reach 192\.168\.0\.193:47221: connect EHOSTUNREACH/);
  const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
  assert.match(unreachableReason("192.168.0.193", 47221, refused, "darwin"), /nothing is sharing on port 47221/);
});
