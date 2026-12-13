// A URL on a computer's own loopback: a dev server a paired computer's
// thread runs is opened here on a port forwarded to it (tun1), so its URL's
// port is swapped for the one here.

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]", "[::]"]);
const WEB: ReadonlySet<string> = new Set(["http:", "https:", "ws:", "wss:"]);

/** The port a loopback web URL names, or null for any other URL. */
export function loopbackPort(url: string): number | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!WEB.has(parsed.protocol) || !LOOPBACK_HOSTS.has(parsed.hostname)) return null;
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" || parsed.protocol === "wss:" ? 443 : 80;
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}

/** [url] on [port] of this computer's loopback (0.0.0.0, which a Browser cannot open, as 127.0.0.1). */
export function onLocalPort(url: string, port: number): string {
  const parsed = new URL(url);
  if (parsed.hostname === "0.0.0.0" || parsed.hostname === "[::]") parsed.hostname = "127.0.0.1";
  parsed.port = String(port);
  return parsed.toString();
}
