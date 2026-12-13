// Serves the built Storybook (`npm run build-storybook`) on 127.0.0.1 for the
// stories run: plain files, no dev server, so a story loads as it was built.
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../storybook-static");
const port = Number(process.env.CS_STORIES_PORT ?? 6106);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".wasm": "application/wasm" };

if (!existsSync(join(root, "index.json"))) {
  console.error(`No built Storybook at ${root}: run "npm run build-storybook" first.`);
  process.exit(1);
}

createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname);
  const file = normalize(join(root, path === "/" ? "index.html" : path));
  if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "max-age=3600" });
  createReadStream(file).pipe(response);
}).listen(port, "127.0.0.1", () => console.log(`stories on http://127.0.0.1:${port}`));
