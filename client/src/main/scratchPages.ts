// Teammates' scratch folders served over http, so a page a teammate makes
// opens in its deck's Browser like a local site. Loopback only, GET and HEAD only, and only
// a file inside `<data>/workspaces/<board>/team/<teammate>/scratch/`:
// anything that resolves outside it, a symlink among them, is a 404.
//
// An address is `/<key>/<board>/<teammate>/<path>`. The key is made fresh at
// each launch, so a page elsewhere on the web that finds the port still
// cannot name a file.
import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { CHANNEL } from "../shared/bridge.ts";
import { handle } from "./handlers.ts";

const KEY = randomBytes(16).toString("hex");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
  ".md": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/plain; charset=utf-8",
};

/** One path segment as a board or teammate id may be: no separators, nothing that climbs. */
const plain = (segment: string): boolean => segment !== "" && segment !== "." && segment !== ".." && !/[\\/]/.test(segment);

/** Whether [inner] is [outer] or inside it. */
const within = (outer: string, inner: string): boolean => {
  const rel = relative(outer, inner);
  return !rel.startsWith("..") && !isAbsolute(rel);
};

/** [board]'s teammate [teammate]'s scratch folder, unresolved. */
const scratchOf = (dataDir: string, board: string, teammate: string): string => join(dataDir, "workspaces", board, "team", teammate, "scratch");

/** The file [segments] (after the key) names, or null when it may not be served. */
async function resolveFile(dataDir: string, segments: string[]): Promise<string | null> {
  const [board, teammate, ...rest] = segments;
  if (!board || !teammate || !plain(board) || !plain(teammate)) return null;
  // A folder's address serves its index page.
  if (rest.length === 0) rest.push("index.html");
  else if (rest.at(-1) === "") rest[rest.length - 1] = "index.html";
  if (!rest.every(plain)) return null;
  const root = scratchOf(dataDir, board, teammate);
  const target = resolve(root, ...rest);
  if (!within(root, target)) return null;
  try {
    const [realRoot, real] = await Promise.all([realpath(root), realpath(target)]);
    if (!within(realRoot, real)) return null;
    return (await stat(real)).isFile() ? real : null;
  } catch {
    return null;
  }
}

let server: Promise<Server> | null = null;

function start(dataDir: string): Promise<Server> {
  server ??= new Promise((done, fail) => {
    const s = createServer((request, response) => {
      void (async () => {
        if (request.method !== "GET" && request.method !== "HEAD") {
          response.writeHead(405).end();
          return;
        }
        const segments = new URL(request.url ?? "/", "http://127.0.0.1").pathname.split("/").slice(1).map((s) => {
          try {
            return decodeURIComponent(s);
          } catch {
            return "..";
          }
        });
        const file = segments[0] === KEY ? await resolveFile(dataDir, segments.slice(1)) : null;
        if (!file) {
          response.writeHead(404).end();
          return;
        }
        response.writeHead(200, { "Content-Type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", "Cache-Control": "no-store" });
        if (request.method === "HEAD") return void response.end();
        createReadStream(file)
          .on("error", () => response.destroy())
          .pipe(response);
      })().catch(() => {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    });
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => done(s));
  });
  return server;
}

/**
 * The address of [path] in [teammateId]'s scratch folder of the workspace
 * whose data is in [workspaceDir], or null when [path] is not a file in it.
 * The server starts on the first ask.
 */
async function scratchPageUrl(dataDir: string, workspaceDir: string, teammateId: string, path: string): Promise<string | null> {
  const workspaces = join(dataDir, "workspaces");
  const board = relative(workspaces, resolve(workspaceDir));
  if (!plain(board) || !plain(teammateId)) return null;
  const root = scratchOf(dataDir, board, teammateId);
  const rel = relative(root, resolve(root, path));
  if (!rel || !within(root, resolve(root, path))) return null;
  const rest = rel.split(sep);
  if (!(await resolveFile(dataDir, [board, teammateId, ...rest]))) return null;
  const { port } = (await start(dataDir)).address() as AddressInfo;
  return `http://127.0.0.1:${port}/${[KEY, board, teammateId, ...rest].map(encodeURIComponent).join("/")}`;
}

export function serveScratchPages(dataDir: string): void {
  handle(CHANNEL.scratchPage, (_, workspaceDir: string, teammateId: string, path: string) =>
    scratchPageUrl(dataDir, workspaceDir, teammateId, path).catch(() => null),
  );
}
