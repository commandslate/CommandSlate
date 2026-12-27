// Phone access with no Tailscale: this computer's own certificate, and which
// of its addresses a phone on the same network reaches it at.
//
// Nobody vouches for an address like 192.168.1.20, so no authority signs a
// certificate for it. The computer signs its own, and the pairing link carries
// that certificate's SHA-256 (the pin). The phone app talks only to a server
// that shows exactly that certificate, so someone else on the network can
// neither read what is said nor stand in the middle. A browser cannot be told
// a pin, which is why this way in is for the app alone.
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";
import { createSocket } from "node:dgram";
import { mkdirSync, readFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { join } from "node:path";

import { writePrivateAtomic } from "../environmentsStore.ts";

/** The pairing link's second part: the certificate's SHA-256, in hex. */
export type LanIdentity = { key: string; cert: string; pin: string };

const YEARS = 10;

const size = (n: number): Buffer => (n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]));
const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), size(body.length), body]);
};
const seq = (...parts: Buffer[]) => der(0x30, ...parts);
const ECDSA_SHA256 = seq(Buffer.from("06082a8648ce3d040302", "hex"));
/** CN=CommandSlate. The name says nothing a phone relies on: it checks the pin. */
const NAME = seq(der(0x31, seq(Buffer.from("0603550403", "hex"), der(0x0c, Buffer.from("CommandSlate")))));

/** UTCTime holds years to 2049; past that the same moment is a GeneralizedTime. */
function time(at: Date): Buffer {
  const digits = at.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  return at.getUTCFullYear() < 2050 ? der(0x17, Buffer.from(`${digits.slice(2)}Z`)) : der(0x18, Buffer.from(`${digits}Z`));
}

/** A fresh P-256 key and a certificate it signs for itself. */
export function makeIdentity(now = new Date()): LanIdentity {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const serial = randomBytes(16);
  // A serial number is a positive integer: its first bit is clear and its first byte is not zero.
  serial[0] = (serial[0]! & 0x7f) | 0x40;
  const from = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const to = new Date(now.getTime());
  to.setUTCFullYear(to.getUTCFullYear() + YEARS);
  const body = seq(der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), ECDSA_SHA256, NAME, seq(time(from), time(to)), NAME, publicKey.export({ type: "spki", format: "der" }));
  const raw = seq(body, ECDSA_SHA256, der(0x03, Buffer.from([0]), sign("sha256", body, privateKey)));
  const cert = new X509Certificate(raw);
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }) as string, cert: cert.toString(), pin: pinOf(cert) };
}

const pinOf = (cert: X509Certificate): string => createHash("sha256").update(cert.raw).digest("hex");

/**
 * This computer's identity for phones on its network, made on first use and
 * kept in `<data>/phone/` (0600). It is never renewed: a phone trusts the pin
 * and nothing else about the certificate, so a new one would unpair them all.
 */
export function lanIdentity(dataDir: string): LanIdentity {
  const dir = join(dataDir, "phone");
  const keyPath = join(dir, "lan-key.pem");
  const certPath = join(dir, "lan-cert.pem");
  try {
    const key = readFileSync(keyPath, "utf8");
    const cert = new X509Certificate(readFileSync(certPath, "utf8"));
    if (cert.checkPrivateKey(createPrivateKey(key))) return { key, cert: cert.toString(), pin: pinOf(cert) };
  } catch {
    // None yet, or not one that reads: made below.
  }
  const made = makeIdentity();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writePrivateAtomic(keyPath, made.key);
  writePrivateAtomic(certPath, made.cert);
  return made;
}

/**
 * Whether [host] is an IPv4 address only a private network routes: 10/8,
 * 172.16/12 or 192.168/16. Not loopback, not the wildcard, not a public
 * address, and not 100.64/10, which is Tailscale's and has its own way in.
 */
export function isPrivateAddress(host: string): boolean {
  if (!isIPv4(host)) return false;
  const [a, b] = host.split(".").map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Throws unless [host] is one private address: phone access never listens on every address, nor on a public one. */
export function assertPrivate(host: string): void {
  if (!isPrivateAddress(host)) throw new Error(`phone access on the local network binds one private address only, not ${host || "every address"}`);
}

/**
 * The address this computer has on the network it reaches the world by; null
 * when that is not a private one. Connecting a UDP socket picks the route and
 * sends nothing.
 */
export function lanAddress(): Promise<string | null> {
  return new Promise((done) => {
    const socket = createSocket("udp4");
    const end = (address: string | null) => {
      socket.close();
      done(address && isPrivateAddress(address) ? address : null);
    };
    socket.once("error", () => end(null));
    // 192.0.2.1 is an address set aside for documentation: it names no computer.
    socket.connect(53, "192.0.2.1", () => {
      try {
        end(socket.address().address);
      } catch {
        end(null);
      }
    });
  });
}
