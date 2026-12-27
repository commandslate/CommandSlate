// `npm run dev`: the window on a Vite dev server, so a saved component or
// stylesheet shows in the open window without losing its state. The main
// process, the preload and the phone page are built once; a change to one needs
// a restart.
import { spawn } from "node:child_process";

import { createServer } from "vite";

import { buildAppleSpeech, buildKokoroSidecar, buildMainAndPreload, buildPhonePage, here, renderer, stageWhisper } from "./bundles.mjs";
import { devElectron, devElectronArgs } from "./devApp.mjs";

// Hot reload needs an inline script and a socket, which the shipped page's
// policy refuses. Only the dev server's copy of the page is loosened, and only
// its default-src: the rest stays as shipped, so a backdrop or shown-file frame,
// image or video from cs-file: shows here as it does in a release.
const devPolicy = {
  name: "dev-content-security-policy",
  transformIndexHtml: (html) =>
    html.replace(/(http-equiv="Content-Security-Policy"\s+content="[^"]*?)default-src 'self'/, `$1default-src 'self' 'unsafe-inline' data: ws://127.0.0.1:*`),
};

// The dev server sets NODE_ENV=development in this process. The window, its
// engine and every agent and shell the engine starts must not inherit it, or
// an `npm run build` an agent runs from here builds React for development.
const nodeEnv = process.env.NODE_ENV;

buildKokoroSidecar();
stageWhisper();
buildAppleSpeech();
await buildMainAndPreload();
await buildPhonePage();
const server = await createServer({
  ...renderer,
  base: "/",
  plugins: [...renderer.plugins, devPolicy],
  server: { host: "127.0.0.1", port: Number(process.env.CS_DESKTOP_DEV_PORT ?? 5199), strictPort: true },
});
await server.listen();
const url = server.resolvedUrls.local[0];
console.log(`Renderer served at ${url}`);

const env = { ...process.env, CS_DESKTOP_DEV_URL: url };
if (nodeEnv === undefined) delete env.NODE_ENV;
else env.NODE_ENV = nodeEnv;
const app = spawn(devElectron(), [...devElectronArgs(), "."], { cwd: here, stdio: "inherit", env });
const stop = () => void server.close().finally(() => process.exit());
app.on("exit", stop);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.kill());
