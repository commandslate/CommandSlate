// `npm start`: the built app in the dev Electron (devApp.mjs), named and
// iconned as CommandSlate.
import { spawn } from "node:child_process";
import { dirname } from "node:path";

import { devElectron, devElectronArgs } from "./devApp.mjs";

const here = dirname(new URL(import.meta.url).pathname);
const app = spawn(devElectron(), [...devElectronArgs(), "."], { cwd: here, stdio: "inherit" });
app.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.kill(signal));
