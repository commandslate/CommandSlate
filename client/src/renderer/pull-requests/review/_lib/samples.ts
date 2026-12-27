// Made-up reviews for the stories.
import type { PullRequestFile, PullRequestReview, PullRequestThread } from "../../../../engine/wire.ts";
import type { DraftComment } from "./useReview.ts";

const LIMITS = `@@ -1,5 +1,6 @@
 export const WINDOW = 60;
 export function keyOf(req: Request) {
-  return req.ip;
+  const account = req.account;
+  return account ?? req.ip;
 }
 
@@ -40,3 +41,3 @@ export function refill() {
   // The bucket fills by the second.
-  return Math.min(100, tokens + rate);
+  return Math.min(MAX, tokens + rate);
 }`;

const file = (path: string, change: PullRequestFile["change"], added: number, removed: number, more: Partial<PullRequestFile> = {}): PullRequestFile => ({
  path, change, added, removed, viewed: "unviewed", sign: path, ...more,
});

export const MODIFIED = file("src/limits/keys.ts", "modified", 3, 2, { patch: LIMITS });
export const RENAMED = file("docs/limits.md", "renamed", 0, 0, { oldPath: "docs/rate-limits.md" });
export const BINARY = file("assets/limits.png", "modified", 0, 0);
export const LARGE = file("src/generated/schema.ts", "modified", 6120, 5987, { withheld: true });
export const FILES = [MODIFIED, RENAMED, file("src/limits/ip.ts", "deleted", 0, 2, { patch: "@@ -1,2 +0,0 @@\n-export const byIp = (req: Request) => req.ip;\n-export default byIp;", viewed: "viewed" }), BINARY, LARGE];

export const COMMENT: DraftComment = {
  id: "c1", path: MODIFIED.path, side: "new", startLine: 3, line: 4, code: ["  const account = req.account;", "  return account ?? req.ip;"], body: "Name what it is keyed on: a reader has to look twice.", fits: true,
};
export const STRAY: DraftComment = {
  id: "c2", path: "src/limits/window.ts", side: "new", startLine: 18, line: 18, code: ["  const now = Date.now();"], body: "Take the clock as an argument, so a test can set it.", fits: false,
};
export const THREAD: PullRequestThread = {
  discussion: "55", path: MODIFIED.path, side: "new", line: 3, resolved: false, outdated: false, canReply: true,
  comments: [
    { author: "ada", body: "Is `account` always set here?", at: new Date(Date.now() - 3 * 3_600_000).toISOString() },
    { author: "sam", body: "The gateway sets it for every signed-in call.", at: new Date(Date.now() - 2 * 3_600_000).toISOString() },
  ],
};

export const REVIEW: PullRequestReview = {
  host: "github", number: 412, title: "Rate limit the public API per key", url: "https://github.com/acme/acme-api/pull/412", viewer: "kit", head: "a1b2c3d", files: FILES, threads: [THREAD],
  verdicts: [{ verdict: "comment" }, { verdict: "approve" }, { verdict: "requestChanges" }], canSubmit: true,
  draft: { rev: 4, comments: [COMMENT], summary: "", replies: [] },
};
