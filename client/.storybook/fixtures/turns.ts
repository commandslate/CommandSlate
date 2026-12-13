// Sample turns and git patches for Turn diffs and the chat's turn rows:
// two neutral repos, and the kinds of change a patch carries.
import type { Checkout } from "../../src/engine/wire.ts";
import { parsePatch, type PatchFile } from "../../src/renderer/turn-diffs/_lib/patch.ts";
import type { Entry, Turn } from "../../src/renderer/turn-diffs/_lib/turns.ts";
import { AT } from "./chat.ts";

const lines = (...rows: string[]) => `${rows.join("\n")}\n`;

export const MODIFIED = lines(
  "diff --git a/src/session.ts b/src/session.ts",
  "index 3b18e51..a9c2f04 100644",
  "--- a/src/session.ts",
  "+++ b/src/session.ts",
  '@@ -12,6 +12,7 @@ import { readToken } from "./token";',
  " ",
  " export async function refresh(session: Session): Promise<Session> {",
  "-  const token = await readToken(session.id);",
  "+  const token = await readToken(session.id, { fresh: true });",
  "+  if (!token) throw new SessionExpired(session.id);",
  "   return { ...session, token, refreshedAt: Date.now() };",
  " }",
  " ",
  "@@ -40,3 +41,3 @@ export function isExpired(session: Session): boolean {",
  "   const age = Date.now() - session.refreshedAt;",
  "-  return age > 60 * 60 * 1000;",
  "+  return age > SESSION_TTL_MS;",
  " }",
);

export const ADDED = lines(
  "diff --git a/src/errors.ts b/src/errors.ts",
  "new file mode 100644",
  "index 0000000..5d1c2e7",
  "--- /dev/null",
  "+++ b/src/errors.ts",
  "@@ -0,0 +1,6 @@",
  "+export class SessionExpired extends Error {",
  "+  constructor(readonly sessionId: string) {",
  '+    super("The session has expired");',
  '+    this.name = "SessionExpired";',
  "+  }",
  "+}",
);

export const RENAMED = lines(
  "diff --git a/src/util/time.ts b/src/lib/time.ts",
  "similarity index 92%",
  "rename from src/util/time.ts",
  "rename to src/lib/time.ts",
  "index 1a2b3c4..5d6e7f8 100644",
  "--- a/src/util/time.ts",
  "+++ b/src/lib/time.ts",
  "@@ -1,3 +1,3 @@",
  "-export const HOUR = 3_600_000;",
  "+export const SESSION_TTL_MS = 3_600_000;",
  " export const MINUTE = 60_000;",
  " export const SECOND = 1_000;",
);

export const RENAMED_ONLY = lines("diff --git a/docs/setup.md b/docs/getting-started.md", "similarity index 100%", "rename from docs/setup.md", "rename to docs/getting-started.md");

export const DELETED = lines(
  "diff --git a/src/legacy/cookie.ts b/src/legacy/cookie.ts",
  "deleted file mode 100644",
  "index 9f8e7d6..0000000",
  "--- a/src/legacy/cookie.ts",
  "+++ /dev/null",
  "@@ -1,3 +0,0 @@",
  "-export function readCookie(name: string): string | undefined {",
  '-  return document.cookie.split("; ").find((c) => c.startsWith(name + "="))?.split("=")[1];',
  "-}",
);

export const BINARY = lines("diff --git a/assets/logo.png b/assets/logo.png", "index 1111111..2222222 100644", "Binary files a/assets/logo.png and b/assets/logo.png differ");

/** A file past the fold: it starts closed in Turn diffs. */
const LARGE = lines(
  "diff --git a/src/fixtures/regions.ts b/src/fixtures/regions.ts",
  "new file mode 100644",
  "index 0000000..7a7a7a7",
  "--- /dev/null",
  "+++ b/src/fixtures/regions.ts",
  "@@ -0,0 +1,450 @@",
  ...Array.from({ length: 450 }, (_, i) => `+  { id: "region-${i + 1}", name: "Region ${i + 1}", active: ${i % 3 !== 0} },`),
);

/** A line far longer than the pane, for wrapping. */
export const LONG_LINE = lines(
  "diff --git a/src/config.ts b/src/config.ts",
  "index 4444444..5555555 100644",
  "--- a/src/config.ts",
  "+++ b/src/config.ts",
  "@@ -3,3 +3,3 @@",
  " export const config = {",
  '-  allowedOrigins: ["https://app.example.com", "https://staging.example.com"],',
  '+  allowedOrigins: ["https://app.example.com", "https://staging.example.com", "https://preview.example.com", "https://docs.example.com", "https://status.example.com"],',
  " };",
);

export const WEB = lines(
  "diff --git a/app/login/page.tsx b/app/login/page.tsx",
  "index 6666666..7777777 100644",
  "--- a/app/login/page.tsx",
  "+++ b/app/login/page.tsx",
  "@@ -8,4 +8,7 @@ export default function LoginPage() {",
  "   const params = useSearchParams();",
  '-  const next = params.get("next") || "/";',
  '+  const next = params.get("next") ?? "/";',
  '+  const expired = params.get("reason") === "expired";',
  "   return (",
  "     <main>",
  "+      {expired && <p role=\"status\">Your session ended. Sign in again to carry on.</p>}",
  "+",
);

/** The one file a patch holds. */
export const fileOf = (patch: string): PatchFile => parsePatch(patch)[0]!;
export const entry = (patch: string, repo = "acme-api"): Entry => ({ repo, file: fileOf(patch) });

const count = (patch: string) => parsePatch(patch).reduce((sum, f) => ({ added: sum.added + f.added, removed: sum.removed + f.removed }), { added: 0, removed: 0 });
const repo = (name: string, patch: string) => ({ name, files: parsePatch(patch).length, ...count(patch) });

/** What each turn changed in each repo, as `turnPatch` answers. */
export const PATCHES: Record<string, Record<string, string>> = {
  "turn-1": { "acme-api": ADDED },
  "turn-2": { "acme-api": MODIFIED + ADDED + RENAMED + DELETED + BINARY, "acme-web": WEB },
  "turn-3": { "acme-api": LONG_LINE + LARGE + RENAMED_ONLY },
};

export const TURNS: Turn[] = [
  { id: "turn-1", number: 1, prompt: "Add an error for an expired session", endedAt: AT - 40 * 60_000, repos: [repo("acme-api", PATCHES["turn-1"]!["acme-api"]!)] },
  {
    id: "turn-2",
    number: 2,
    prompt: "Refresh the session token before it expires, and send people back to the login page with a note when it cannot be refreshed.\nKeep the old cookie reader out of it.",
    endedAt: AT - 12 * 60_000,
    repos: [repo("acme-api", PATCHES["turn-2"]!["acme-api"]!), repo("acme-web", PATCHES["turn-2"]!["acme-web"]!)],
  },
  { id: "turn-3", number: 3, prompt: "Allow the preview origins and seed the region list", endedAt: AT, repos: [repo("acme-api", PATCHES["turn-3"]!["acme-api"]!)] },
];

/** A turn still running: from its start checkpoint to the working tree, listed newest and last. */
export const LIVE_TURN: Turn = { id: "turn-live", number: 4, prompt: "Show the session's expiry on the account page", endedAt: 0, live: true, repos: [repo("acme-web", WEB)] };
PATCHES["turn-live"] = { "acme-web": WEB };

/** The turns with one running after them. */
export const TURNS_LIVE: Turn[] = [...TURNS, LIVE_TURN];

/** A turn git could not read in one repo: listed, its counts 0, the other repo read. */
export const FAILED_TURN: Turn = {
  id: "turn-failed",
  number: 4,
  prompt: "Move the cookie reader into the web app",
  endedAt: AT + 60_000,
  repos: [repo("acme-api", MODIFIED), { name: "acme-web", files: 0, added: 0, removed: 0, failed: true }],
};
PATCHES["turn-failed"] = { "acme-api": MODIFIED };

/** A turn whose every repo failed: still listed, so it is said rather than dropped. */
export const ALL_FAILED_TURN: Turn = { id: "turn-all-failed", number: 4, endedAt: AT + 60_000, repos: [{ name: "acme-api", files: 0, added: 0, removed: 0, failed: true }] };

export const CHECKOUTS: Checkout[] = [
  { folder: "/users/sample/code/acme-api", path: "/Users/sample/.cs/wt/acme-api-3f2a", worktree: true, branch: "feature/session-refresh", changed: 5 },
  { folder: "/users/sample/code/acme-web", path: "/Users/sample/code/acme-web", worktree: false, branch: "main", changed: 1 },
];

export const WORKSPACE = "/Users/sample/Workspaces/acme";
export const THREAD = "t-sample";
