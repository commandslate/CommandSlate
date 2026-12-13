// `npm run storybook`: Storybook on the first free port from 6006 (or
// STORYBOOK_PORT), so another checkout's Storybook never blocks this one.
// Storybook's own check probes the wildcard address, which macOS lets it bind
// while another server holds 127.0.0.1 on that port, so it would pick a taken
// port and fail to listen. Probing the address it serves on avoids that.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { resolve } from "node:path";

import { here } from "./bundles.mjs";

const host = "127.0.0.1";

/** Whether `port` can be listened on at `host` right now. */
const free = (port) =>
  new Promise((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.listen(port, host, () => probe.close(() => done(true)));
  });

let port = Number(process.env.STORYBOOK_PORT ?? 6006);
while (!(await free(port))) port += 1;

const bin = resolve(here, "node_modules/storybook/dist/bin/dispatcher.js");
const child = spawn(process.execPath, [bin, "dev", "--host", host, "-p", String(port), "--exact-port", "--ci", ...process.argv.slice(2)], { cwd: here, stdio: "inherit" });
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
