// What the gateway checks before it answers anything. It hands a page agents
// with a shell, so a request has to come from this machine's own browser, to
// this server by name, from a page this server served, holding this run's
// token:
//
// - bound to 127.0.0.1 only, never the wildcard (`LOOPBACK`, `assertLoopback`);
// - the Host is 127.0.0.1:<port> or localhost:<port>, so a DNS-rebinding page
//   whose name points at 127.0.0.1 is refused (`hostAllowed`);
// - a WebSocket's Origin is this server's own (`originAllowed`), so another
//   site's page cannot open one even with the browser's help;
// - the token, compared in constant time (`sameSecret`), on the socket's
//   upgrade; and the file key on every `cs-file:` request.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { TOKEN_PROTOCOL_PREFIX } from "../../shared/gatewayProtocol.ts";

/** The only address the gateway listens on. */
export const LOOPBACK = "127.0.0.1";

/** Throws unless [host] is the loopback address the gateway may bind. */
export function assertLoopback(host: string): void {
  if (host !== LOOPBACK) throw new Error(`the gateway binds ${LOOPBACK} only, not ${host || "every address"}`);
}

/** A fresh secret: 32 random bytes as hex, which a subprotocol and a path both carry as is. */
export const newSecret = (): string => randomBytes(32).toString("hex");

/** Whether [given] is [secret], in time that does not depend on where they differ, nor on [given]'s length. */
export function sameSecret(given: string | null | undefined, secret: string): boolean {
  if (typeof given !== "string" || given.length === 0 || secret.length === 0) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

/** The names this server answers to on [port]. */
const names = (port: number): string[] => [`127.0.0.1:${port}`, `localhost:${port}`];

/** Whether a request's Host header names this server. */
export function hostAllowed(host: string | undefined, port: number): boolean {
  return named(host, names(port));
}

/** Whether a Host or Origin header is one of [allowed], which are lower case. */
export function named(header: string | undefined, allowed: readonly string[]): boolean {
  return typeof header === "string" && allowed.includes(header.toLowerCase());
}

/** Whether a WebSocket's Origin is a page this server served; a missing one is refused, since every browser sends it. */
export function originAllowed(origin: string | undefined, port: number): boolean {
  return named(origin, names(port).map((name) => `http://${name}`));
}

/** The token a tab offered among its subprotocols; null when it offered none. */
export function tokenFromProtocols(header: string | string[] | undefined): string | null {
  const offered = (Array.isArray(header) ? header.join(",") : (header ?? "")).split(",").map((p) => p.trim());
  const carrying = offered.find((p) => p.startsWith(TOKEN_PROTOCOL_PREFIX));
  return carrying ? carrying.slice(TOKEN_PROTOCOL_PREFIX.length) : null;
}

/** Whether the tab offered [protocol] among its subprotocols. */
export function offers(header: string | string[] | undefined, protocol: string): boolean {
  return (Array.isArray(header) ? header.join(",") : (header ?? "")).split(",").some((p) => p.trim() === protocol);
}
