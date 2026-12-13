// `npm run sizes-app`: the Browser's Sizes test app on http://localhost:4799
// (SIZES_APP_PORT to move it). The page is index.html, and page.ts bundled
// with Effect by esbuild on each load, so an edit shows on the next reload.
// The server's life is an Effect scope: Ctrl-C closes the port and the bundler.
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { context, type BuildContext } from "esbuild";
import { Effect, Fiber } from "effect";

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PORT = 4799;
const port = Number(process.env.SIZES_APP_PORT ?? DEFAULT_PORT);

/** The page's script, bundled in memory; closed with the scope. */
const bundler = Effect.acquireRelease(
  Effect.promise(() =>
    context({ entryPoints: [join(here, "page.ts")], bundle: true, format: "esm", platform: "browser", target: "es2022", write: false, minify: true, logLevel: "silent" }),
  ),
  (ctx) => Effect.promise(() => ctx.dispose()),
);

const send = (res: ServerResponse, status: number, type: string, body: string | Uint8Array) => {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
};

/** One request: the page, its script, or nothing. */
const answer = (ctx: BuildContext) => (req: IncomingMessage, res: ServerResponse) => {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  const reply =
    path === "/" || path === "/index.html"
      ? Effect.promise(() => readFile(join(here, "index.html"))).pipe(Effect.map((html) => send(res, 200, "text/html; charset=utf-8", html)))
      : path === "/page.js"
        ? Effect.tryPromise(() => ctx.rebuild()).pipe(
            Effect.map((out) => send(res, 200, "text/javascript; charset=utf-8", out.outputFiles?.[0]?.contents ?? "")),
            Effect.catch((error) => Effect.sync(() => send(res, 500, "text/plain", `page.ts did not build: ${String(error)}`))),
          )
        : Effect.sync(() => send(res, 404, "text/plain", "Not found"));
  Effect.runFork(reply);
};

/** The HTTP server on [port], listening until the scope closes. */
const listening = (ctx: BuildContext) =>
  Effect.acquireRelease(
    Effect.callback<Server, Error>((resume) => {
      const server = createServer(answer(ctx));
      server.once("error", (error) => resume(Effect.fail(error)));
      server.listen(port, "127.0.0.1", () => resume(Effect.succeed(server)));
    }),
    (server) => Effect.callback<void>((resume) => void server.close(() => resume(Effect.void))),
  );

const main = Effect.scoped(
  Effect.gen(function* () {
    const ctx = yield* bundler;
    yield* listening(ctx);
    console.log(`Sizes test app at http://localhost:${port}/`);
    yield* Effect.never;
  }),
);

const fiber = Effect.runFork(main);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void Effect.runPromise(Fiber.interrupt(fiber)).then(() => process.exit(0)));
fiber.addObserver((exit) => {
  if (exit._tag === "Failure") {
    console.error(`The Sizes test app stopped: ${String(exit.cause)}`);
    process.exit(1);
  }
});
