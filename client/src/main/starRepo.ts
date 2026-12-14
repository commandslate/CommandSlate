// The one-click star: `gh api` as the operator's own signed-in GitHub CLI,
// run only when they press "Star on GitHub". Any failure (no `gh`, signed
// out, offline) answers false and the page opens the repo in the browser.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import { CHANNEL, type GhStar } from "../shared/bridge.ts";
import { STAR_REPO } from "../shared/starRepo.ts";
import { handle } from "./handlers.ts";

const BUDGET_MS = 15_000;

/** A launched app's PATH lacks the folders `gh` installs into, so they are added. */
function searchPath(): string {
  const extra =
    process.platform === "win32"
      ? [join(process.env.ProgramFiles ?? "C:\\Program Files", "GitHub CLI")]
      : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", join(homedir(), ".local", "bin")];
  return [process.env.PATH, ...extra].filter(Boolean).join(delimiter);
}

/** Runs `gh` with [args]; whether it exited cleanly. */
function gh(args: string[]): Promise<boolean> {
  return new Promise((done) => {
    execFile("gh", args, { timeout: BUDGET_MS, windowsHide: true, env: { ...process.env, PATH: searchPath(), GH_PROMPT_DISABLED: "1" } }, (error) => done(!error));
  });
}

/** Stars the repo through `gh`; false when it could not. */
export async function starWithGh(): Promise<boolean> {
  const starred = await gh(["api", "-X", "PUT", `/user/starred/${STAR_REPO}`]);
  if (starred) ghStar = Promise.resolve("starred");
  return starred;
}

let ghStar: Promise<GhStar> | null = null;

/**
 * Whether `gh` is installed and signed in, and if so whether the operator has
 * starred the repo already (GitHub answers 204 for starred, 404 for not, and
 * any other failure reads as not starred). Asked once a run, when the star
 * prompt first wants it, never at startup.
 */
export function ghStarStatus(): Promise<GhStar> {
  ghStar ??= (async (): Promise<GhStar> => {
    if (!(await gh(["auth", "status"]))) return "none";
    return (await gh(["api", `/user/starred/${STAR_REPO}`])) ? "starred" : "unstarred";
  })();
  return ghStar;
}

export function serveStarRepo(): void {
  handle(CHANNEL.starRepo, () => starWithGh());
  handle(CHANNEL.ghStarStatus, () => ghStarStatus());
}
