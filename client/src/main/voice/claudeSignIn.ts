// Signing in to Claude for the voice call without an API key: Anthropic's
// own `ant` CLI holds the sign-in, and this only starts it and asks whether
// one is there. The token is never read here; the voice agent asks `ant`
// for it when a call runs.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const exe = process.platform === "win32" ? "ant.exe" : "ant";

/** `ant` on PATH or where its installers put it. Apache Ant shares the name: `signedIn` tells them apart. */
function candidates(): string[] {
  const dirs = [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", join(homedir(), "go", "bin")];
  return [...new Set(dirs.filter(Boolean).map((dir) => join(dir, exe)))].filter((path) => existsSync(path));
}

const run = (path: string, args: string[], timeout: number) =>
  new Promise<boolean>((resolve) => {
    execFile(path, args, { timeout, windowsHide: true }, (error, stdout) => resolve(!error && stdout.trim().length > 0));
  });

/** The `ant` that holds a sign-in, when one does. Its output is only ever checked for being there. */
export async function signedInAnt(): Promise<string | null> {
  for (const path of candidates()) if (await run(path, ["auth", "print-credentials", "--access-token"], 15_000)) return path;
  return null;
}

/** Anthropic's CLI, signed in or not: the first `ant` that knows the `auth` command. */
export async function anthropicCli(): Promise<string | null> {
  for (const path of candidates()) if (await run(path, ["auth", "--help"], 10_000)) return path;
  return null;
}

/** Opens the browser sign-in and waits for it to end, for up to five minutes. */
export function signIn(path: string): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn(path, ["auth", "login"], { stdio: "ignore", windowsHide: true });
    const timer = setTimeout(() => child.kill(), 5 * 60_000);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    child.on("error", done);
    child.on("exit", done);
  });
}
