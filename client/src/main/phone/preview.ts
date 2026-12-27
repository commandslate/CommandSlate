// A paired phone trying a web app one of the operator's threads runs here:
// the door between the tailnet and one loopback dev server.
//
// It listens on 127.0.0.1 only; a second Tailscale Serve entry brings the
// tailnet's HTTPS to it, so nothing here is on the network by itself. A
// phone never names an address or a port. It asks for a run of a thread
// (`feed.ts` checks the engine lists it and that it printed a loopback URL),
// and is given a link with a ticket that works once, for a minute. The
// ticket becomes a cookie the page's own script cannot read, and from then
// on every request with it is passed to that one server and nowhere else.
//
// Refused: a Host that is not this door's tailnet address (DNS rebinding),
// anything through Funnel (the internet), a request with no pass, and a
// target that is not loopback or is one of this app's own ports.
import { randomBytes } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";

import { LOOPBACK } from "../gateway/security.ts";

export const TICKET_MS = 60_000;
/** A pass unused for this long is dropped. */
export const PASS_IDLE_MS = 30 * 60_000;
const MAX_PASSES = 16;
const MAX_TICKETS = 16;
export const OPEN_PATH = "/__commandslate/open";
const COOKIE = "__cs_preview";

const LOCAL_NAMES = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"]);

/** The loopback port and path [url] names, or null when it is not a plain http address on this computer. */
export function localTarget(url: string, own: readonly number[] = []): { port: number; path: string } | null {
  let at: URL;
  try {
    at = new URL(url);
  } catch {
    return null;
  }
  if (at.protocol !== "http:" || at.username || at.password || !LOCAL_NAMES.has(at.hostname)) return null;
  const port = Number(at.port || 80);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || own.includes(port)) return null;
  return { port, path: `${at.pathname}${at.search}` };
}

/** This computer by its two loopback addresses. A dev server often listens on one alone (Vite and Astro take `::1` where `localhost` reads so). */
const LOOPBACKS = [LOOPBACK, "::1"] as const;

/** Which loopback address answers on [port]: the first that takes a connection, else the IPv4 one. */
function loopbackOf(port: number): Promise<string> {
  const tried = (host: string) =>
    new Promise<boolean>((done) => {
      const socket = connect(port, host);
      socket.setTimeout(1500, () => (socket.destroy(), done(false)));
      socket.once("connect", () => (socket.destroy(), done(true))).once("error", () => done(false));
    });
  return LOOPBACKS.reduce<Promise<string | null>>(async (found, host) => (await found) ?? ((await tried(host)) ? host : null), Promise.resolve(null)).then((host) => host ?? LOOPBACK);
}

type Pass = { phone: string; port: number; usedAt: number };
type Ticket = { phone: string; port: number; path: string; until: number };

export type PreviewDoor = {
  readonly port: number;
  /** A link's path and ticket for [phone] to open the server on [port] at [path]. */
  ticket(phone: string, port: number, path: string): string;
  /** Ends every pass and ticket of [phone], and what it has open. */
  cut(phone: string): void;
  close(): Promise<void>;
};

export type DoorOptions = {
  /** 0 for any free port. */
  port: number;
  /** The address phones open this door at, without a scheme; null while unknown, when nobody is answered. */
  address: () => string | null;
  /** Whether [phone] is still paired. */
  paired: (phone: string) => boolean;
  now?: () => number;
};

const refuse = (response: ServerResponse, status: number) => response.writeHead(status, { "content-type": "text/plain", "cache-control": "no-store" }).end();

const cookieOf = (request: IncomingMessage): string | undefined =>
  (request.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);

/** The request's cookies without this door's own, which the app behind it never sees. */
const withoutPass = (cookie: string | undefined): string | undefined => {
  const rest = (cookie ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith(`${COOKIE}=`));
  return rest.length > 0 ? rest.join("; ") : undefined;
};

export async function startPreviewDoor(options: DoorOptions): Promise<PreviewDoor> {
  const now = options.now ?? Date.now;
  const passes = new Map<string, Pass>();
  const tickets = new Map<string, Ticket>();
  const open = new Map<string, Set<Duplex>>();

  /** The loopback address each target answers on, found once and forgotten when it stops answering. */
  const hosts = new Map<number, string>();
  const hostOf = async (port: number): Promise<string> => {
    const known = hosts.get(port);
    if (known) return known;
    const host = await loopbackOf(port);
    hosts.set(port, host);
    return host;
  };

  const allowed = (request: IncomingMessage): number => {
    const address = options.address();
    if (!address || (request.headers.host ?? "").toLowerCase() !== address.toLowerCase()) return 421;
    if (request.headers["tailscale-funnel-request"] !== undefined) return 403;
    return 0;
  };

  const passOf = (request: IncomingMessage): Pass | null => {
    const key = cookieOf(request);
    const pass = key ? passes.get(key) : undefined;
    if (!key || !pass) return null;
    if (now() - pass.usedAt > PASS_IDLE_MS || !options.paired(pass.phone)) {
      passes.delete(key);
      return null;
    }
    pass.usedAt = now();
    return pass;
  };

  /** The headers the app behind the door is sent: as if asked on this computer. */
  const forwarded = (request: IncomingMessage, port: number): Record<string, string | string[]> => {
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (value === undefined || name === "host" || name === "cookie" || name.startsWith("tailscale-") || name.startsWith("x-forwarded-")) continue;
      headers[name] = value;
    }
    const cookie = withoutPass(request.headers.cookie);
    if (cookie) headers.cookie = cookie;
    headers.host = `localhost:${port}`;
    // A dev server takes its own origin, not the tailnet's.
    if (typeof request.headers.origin === "string") headers.origin = `http://localhost:${port}`;
    return headers;
  };

  const enter = (request: IncomingMessage, response: ServerResponse) => {
    const key = new URL(request.url ?? "/", "http://door").searchParams.get("t") ?? "";
    const ticket = tickets.get(key);
    tickets.delete(key);
    if (!ticket || ticket.until < now() || !options.paired(ticket.phone)) return refuse(response, 403);
    while (passes.size >= MAX_PASSES) passes.delete(passes.keys().next().value!);
    const pass = randomBytes(32).toString("base64url");
    passes.set(pass, { phone: ticket.phone, port: ticket.port, usedAt: now() });
    response.writeHead(303, { location: ticket.path.startsWith("/") && !ticket.path.startsWith("//") ? ticket.path : "/", "set-cookie": `${COOKIE}=${pass}; Path=/; HttpOnly; Secure; SameSite=Lax`, "cache-control": "no-store", "referrer-policy": "no-referrer" }).end();
  };

  const server: Server = createServer((request, response) => {
    const no = allowed(request);
    if (no) return refuse(response, no);
    if ((request.url ?? "").split("?")[0] === OPEN_PATH) return enter(request, response);
    const pass = passOf(request);
    if (!pass) return refuse(response, 401);
    // Held until the address is known, so a body is not lost meanwhile.
    request.pause();
    void hostOf(pass.port).then((host) => {
      const upstream = httpRequest({ host, port: pass.port, method: request.method, path: request.url, headers: forwarded(request, pass.port) }, (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      });
      upstream.on("error", () => (hosts.delete(pass.port), response.headersSent ? response.destroy() : refuse(response, 502)));
      response.on("close", () => upstream.destroy());
      request.pipe(upstream);
    });
  });

  // A dev server's live reload is a WebSocket: the same checks, then the bytes passed both ways.
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pass = allowed(request) === 0 ? passOf(request) : null;
    if (!pass) return socket.destroy();
    const upstream: Socket = connect(pass.port, hosts.get(pass.port) ?? LOOPBACK, () => {
      const lines = [`${request.method} ${request.url} HTTP/1.1`];
      for (const [name, value] of Object.entries(forwarded(request, pass.port))) for (const one of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${one}`);
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length > 0) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    const mine = open.get(pass.phone) ?? new Set<Duplex>();
    open.set(pass.phone, mine.add(socket));
    const done = () => {
      mine.delete(socket);
      upstream.destroy();
      socket.destroy();
    };
    upstream.on("error", done).on("close", done);
    socket.on("error", done).on("close", done);
  });

  await new Promise<void>((ready, failed) => {
    server.once("error", failed);
    server.listen(options.port, LOOPBACK, () => ready());
  });
  const at = server.address();
  const port = typeof at === "object" && at ? at.port : 0;

  return {
    port,
    ticket(phone, target, path) {
      for (const [key, one] of tickets) if (one.until < now()) tickets.delete(key);
      while (tickets.size >= MAX_TICKETS) tickets.delete(tickets.keys().next().value!);
      const key = randomBytes(32).toString("base64url");
      tickets.set(key, { phone, port: target, path, until: now() + TICKET_MS });
      return `${OPEN_PATH}?t=${key}`;
    },
    cut(phone) {
      for (const [key, one] of passes) if (one.phone === phone) passes.delete(key);
      for (const [key, one] of tickets) if (one.phone === phone) tickets.delete(key);
      for (const socket of open.get(phone) ?? []) socket.destroy();
      open.delete(phone);
    },
    close: () =>
      new Promise((closed) => {
        for (const sockets of open.values()) for (const socket of sockets) socket.destroy();
        server.closeAllConnections();
        server.close(() => closed());
      }),
  };
}
