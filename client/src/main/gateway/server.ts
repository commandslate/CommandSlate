// The gateway's HTTP side, with no Electron in it so its checks are tested on
// their own (`server.test.ts`). It serves three things on 127.0.0.1:
//
// - the renderer's build (the same `renderer/index.html` and assets the app
//   loads), GET and HEAD only, nothing outside that folder and no dotfile.
//   It is the code every installed app carries and holds no data, so it is
//   served to a page without the token: a page's first load cannot carry it,
//   since the token is in the address's fragment, which never leaves the
//   browser. Everything that reaches data asks for a secret;
// - `cs-file:` addresses under `/cs-file/<fileKey>/...`, which a tab is told
//   the key for once its socket is open;
// - the bridge, on the WebSocket at `/ws`, opened only with the token.
//
// Every request names this server in its Host (DNS rebinding), a socket's
// Origin is this server's own, and nothing is answered with a CORS header.
import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as WebStream } from "node:stream/web";

import { GATEWAY_PROTOCOL, LOCAL_FILE_PATH, MAX_MESSAGE_BYTES, SOCKET_PATH } from "../../shared/gatewayProtocol.ts";
import { assertLoopback, hostAllowed, LOOPBACK, offers, originAllowed, sameSecret, tokenFromProtocols } from "./security.ts";
import { acceptWebSocket, type WsSocket } from "./ws.ts";

/** A served file's type by its ending. */
export const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};

/** Said on every answer: no sniffing, no referrer, no caching of anything that may hold data. */
export const ALWAYS = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" } as const;

export type GatewayServerOptions = {
  /** Must be 127.0.0.1; anything else is refused before a socket opens. */
  host?: string;
  /** 0 for any free port. */
  port: number;
  /** The run's token, asked for on the socket's upgrade. */
  token: string;
  /** The key a `cs-file:` request carries in its path. */
  fileKey: string;
  /** The renderer's build folder: `dist/renderer`. */
  rendererDir: string;
  /** Answers a `cs-file:` address (`main/localFiles.ts`'s answerLocal); its CSP is rewritten for http here. */
  answerLocal: (request: Request) => Promise<Response>;
  /** A tab's socket, open and checked. */
  onSocket: (socket: WsSocket) => void;
};

export type GatewayServer = { readonly port: number; close(): Promise<void> };

/** A policy with its `cs-file:` sources pointed at this server's files instead; nothing else in it changes. */
export function filePolicy(policy: string, port: number, fileKey: string): string {
  const files = [LOOPBACK, "localhost"].map((name) => `http://${name}:${port}${LOCAL_FILE_PATH}${fileKey}/`).join(" ");
  return policy.replace(/(^|\s)cs-file:/g, `$1${files}`);
}

/** The renderer's index.html with its policy meta rewritten for a tab: this server's files, and its socket. */
export function tabIndex(html: string, port: number, fileKey: string): string {
  const sockets = [LOOPBACK, "localhost"].map((name) => `ws://${name}:${port}${SOCKET_PATH}`).join(" ");
  return html.replace(/(<meta\s+http-equiv="Content-Security-Policy"\s+content=")([^"]*)(")/, (_all, open: string, policy: string, close: string) => {
    const swapped = filePolicy(policy, port, fileKey);
    // The tab's own socket replaces the app window's connect-src: a policy's first copy of a directive is the one that counts.
    return `${open}${swapped.replace(/;\s*connect-src[^;]*/, "")}; connect-src 'self' ${sockets}${close}`;
  });
}

/** The file in [root] that [pathname] names, or null: nothing outside it, no dotfile, no folder. */
export async function rendererFile(root: string, pathname: string): Promise<string | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const parts = decoded.split("/").filter((p) => p !== "");
  if (parts.length === 0) parts.push("index.html");
  if (parts.some((p) => p.startsWith(".") || p.includes("\\") || p.includes("\0"))) return null;
  const target = resolve(root, ...parts);
  const inside = (outer: string, inner: string) => {
    const rel = relative(outer, inner);
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  };
  if (!inside(root, target)) return null;
  try {
    const [realRoot, real] = await Promise.all([realpath(root), realpath(target)]);
    if (!inside(realRoot, real)) return null;
    return (await stat(real)).isFile() ? real : null;
  } catch {
    return null;
  }
}

export function refuse(response: ServerResponse, status: number): void {
  response.writeHead(status, { ...ALWAYS, "Content-Length": "0", "Cache-Control": "no-store" }).end();
}

export async function startGatewayServer(options: GatewayServerOptions): Promise<GatewayServer> {
  const host = options.host ?? LOOPBACK;
  assertLoopback(host);
  let port = 0;

  const serveLocal = async (request: IncomingMessage, response: ServerResponse, rest: string, search: string) => {
    const slash = rest.indexOf("/");
    const key = slash < 0 ? rest : rest.slice(0, slash);
    if (!sameSecret(key, options.fileKey) || slash < 0) return refuse(response, 404);
    const range = request.headers.range;
    const answer = await options.answerLocal(new Request(`cs-file://${rest.slice(slash + 1)}${search}`, { headers: range ? { Range: range } : {} }));
    const headers: Record<string, string> = { ...ALWAYS };
    answer.headers.forEach((value, name) => {
      headers[name] = name.toLowerCase() === "content-security-policy" ? filePolicy(value, port, options.fileKey) : value;
    });
    response.writeHead(answer.status, headers);
    if (request.method === "HEAD" || !answer.body) return void response.end();
    Readable.fromWeb(answer.body as WebStream)
      .on("error", () => response.destroy())
      .pipe(response);
  };

  const serveRenderer = async (request: IncomingMessage, response: ServerResponse, pathname: string) => {
    const file = await rendererFile(options.rendererDir, pathname);
    if (!file) return refuse(response, 404);
    const type = TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
    const headers = {
      ...ALWAYS,
      "Content-Type": type,
      "Cache-Control": "no-cache",
      // Another site's page cannot load these as its own scripts or pictures.
      "Cross-Origin-Resource-Policy": "same-origin",
    };
    if (extname(file) === ".html") {
      const html = tabIndex(await readFile(file, "utf8"), port, options.fileKey);
      // Never inside another page's frame.
      response.writeHead(200, { ...headers, "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'" });
      return void response.end(request.method === "HEAD" ? undefined : html);
    }
    response.writeHead(200, headers);
    if (request.method === "HEAD") return void response.end();
    createReadStream(file)
      .on("error", () => response.destroy())
      .pipe(response);
  };

  const server: Server = createServer((request, response) => {
    void (async () => {
      if (!hostAllowed(request.headers.host, port)) return refuse(response, 421);
      if (request.method !== "GET" && request.method !== "HEAD") return refuse(response, 405);
      const url = new URL(request.url ?? "/", `http://${LOOPBACK}`);
      if (url.pathname === SOCKET_PATH) return refuse(response, 426);
      if (url.pathname.startsWith(LOCAL_FILE_PATH)) return serveLocal(request, response, url.pathname.slice(LOCAL_FILE_PATH.length), url.search);
      return serveRenderer(request, response, url.pathname);
    })().catch(() => {
      if (!response.headersSent) refuse(response, 500);
      else response.destroy();
    });
  });

  server.on("upgrade", (request: IncomingMessage, socket, head: Buffer) => {
    const deny = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    const path = new URL(request.url ?? "/", `http://${LOOPBACK}`).pathname;
    if (!hostAllowed(request.headers.host, port)) return deny("421 Misdirected Request");
    if (path !== SOCKET_PATH) return deny("404 Not Found");
    if (!originAllowed(request.headers.origin, port)) return deny("403 Forbidden");
    const protocols = request.headers["sec-websocket-protocol"];
    if (!offers(protocols, GATEWAY_PROTOCOL) || !sameSecret(tokenFromProtocols(protocols), options.token)) return deny("401 Unauthorized");
    const ws = acceptWebSocket(request, socket, head, GATEWAY_PROTOCOL, MAX_MESSAGE_BYTES);
    if (!ws) return;
    sockets.add(ws);
    ws.onClose(() => sockets.delete(ws));
    options.onSocket(ws);
  });
  /** The open sockets, which the http server no longer tracks once upgraded. */
  const sockets = new Set<WsSocket>();

  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(options.port, host, () => {
      server.off("error", fail);
      done();
    });
  });
  port = (server.address() as AddressInfo).port;
  return {
    port,
    close: () =>
      new Promise((done) => {
        for (const ws of [...sockets]) ws.close(1001, "the app is closing");
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
