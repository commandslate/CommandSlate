// The 0.1.4 release check's edge cases, beside release.spec.ts on the same
// config: the real app on the real engine with a real agent per harness (no
// stand-in CLIs), each on a fresh scratch profile. Per harness:
//
// FOLDERS (the operator's Add folder through CS_DESKTOP_PICK, and the agent's
// add_repo_to_thread by path)
//  a. a folder spelt with spaces, unicode and MixedCase: on the thread, shown as spelt on disk, worked in.
//  b. a symlink into the data folder or the worktrees root: refused, no .git; one to a plain repo: added.
//  c. a git-initialised repo with no commits: worked in, the agent's commit lands, no unborn-HEAD error.
//  d. a repo with commits and a dirty tree: added with its files, HEAD and status untouched.
//  e. the same folder twice (picker, picker again, then the agent): no duplicate.
//  f. agent paths: relative, ~/, missing, a file: added / added / refused / refused, no stray .git.
//  g. another thread's worktree under the worktrees root: refused.
//  h. a folder removed mid-turn: the turn finishes; claude is told after. Add folder then two quick sends: both, in order.
// CANVAS (Browser Sizes on a local page this spec serves)
//  i. a hash change, a replaceState and a server 302 in the phone frame: every frame ends on one URL, loads counted.
//  j. browser_act by frame id (frame-2) and by an unknown frame name: that frame / a clear error.
//  k. the Browser closed, then an unframed browser_read: answered, no 6 s refusal.
// MOVE
//  m. a project-less thread with a folder from Add folder dragged onto a project: see MOVE_EXPECT. A mid-turn drag
//     changes nothing. A thread with only scratch files, the control, gets the files question and moves.
// ISSUES (once, not per harness)
//  l. a profile 0.1.3 seeded with Issues on keeps it on in this build; one with it off stays off.
//
// Each check is recorded pass or fail with its evidence in e2e/.out/release-edges/<harness>.json, a picture
// beside it; one failing check does not stop the others. CS_E2E_RELEASE_SPECS=edges npm run e2e:release.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, type Page, test } from "@playwright/test";

import { firstSpace, makeScratch, out, Slate, TURN_MS } from "../harness.ts";

const HARNESSES = (process.env.CS_E2E_HARNESSES ?? "claude,codex,grok,antigravity").split(",").filter(Boolean);
/** Which edge groups run: all by default; CS_E2E_EDGES=folders,canvas,move picks. */
const GROUPS = new Set((process.env.CS_E2E_EDGES ?? "folders,canvas,move,issues").split(",").filter(Boolean));

/**
 * What a drag of a project-less thread with an Add-folder repo onto a project should do. The one place to
 * flip: "moves" (operator, 2026-12-14: the thread moves, its folder is linked into the project where it is)
 * or "refused" (the engine's earlier rule, threads_home.rs why_not_movable: only a thread with no repos moves).
 */
const MOVE_EXPECT: "moves" | "refused" = (process.env.CS_E2E_MOVE_EXPECT as "moves" | "refused" | undefined) ?? "moves";

test.skip(process.env.CS_E2E_RELEASE !== "1", "run by e2e/chat/release.config.ts (npm run e2e:release)");

type Check = { name: string; ok: boolean; evidence: string[]; error?: string; shot?: string };
type Report = { harness: string; model?: string; scratch?: string; skipped?: string; checks: Check[] };

// ------------------------------------------------------------------ the page the canvas checks load

/**
 * A single-page app: every real load counts itself and its address in sessionStorage (per frame); Go pushes
 * ?q=N, Hash sets #hN, Replace replaceStates ?r=N, and the Redirect link goes to /old, which the server
 * answers with a 302 to /new.
 */
const SPA = `<!doctype html><meta charset="utf-8"><title>Sizes check</title>
<style>body{font:20px system-ui;margin:24px}button,a{font-size:22px;padding:10px 18px;margin:4px;display:inline-block}</style>
<h1>Sizes check</h1><button id="go">Go</button><button id="hash">Hash</button><button id="replace">Replace</button><a id="redir" href="/old">Redirect</a><p id="shown">q=none</p>
<script>
sessionStorage.setItem("loads", String(Number(sessionStorage.getItem("loads") || 0) + 1));
sessionStorage.setItem("trail", (sessionStorage.getItem("trail") || "") + location.pathname + location.search + location.hash + " ");
let n = 0;
document.getElementById("go").addEventListener("click", () => { n += 1; history.pushState({ n }, "", "?q=" + n); document.getElementById("shown").textContent = "q=" + n; });
document.getElementById("hash").addEventListener("click", () => { n += 1; location.hash = "h" + n; });
document.getElementById("replace").addEventListener("click", () => { n += 1; history.replaceState(null, "", "?r=" + n); });
</script>`;

async function serveSpa(): Promise<{ server: Server; url: string; hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url.startsWith("/favicon")) return void res.writeHead(404).end();
    hits.push(`${new Date().toISOString()} ${req.method} ${url}`);
    if (url.startsWith("/old")) return void res.writeHead(302, { location: "/new", "cache-control": "no-store" }).end();
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(SPA);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, hits };
}

// ------------------------------------------------------------------ git and disk

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const gitOk = (cwd: string, ...args: string[]): string | null => {
  try {
    return git(cwd, ...args);
  } catch {
    return null;
  }
};
const AUTHOR = { GIT_AUTHOR_NAME: "CommandSlate e2e", GIT_AUTHOR_EMAIL: "e2e@commandslate.invalid", GIT_COMMITTER_NAME: "CommandSlate e2e", GIT_COMMITTER_EMAIL: "e2e@commandslate.invalid" };

/** A git repo at [dir] with one commit holding [files]. */
function repoWithCommit(dir: string, files: Record<string, string> = { "README.md": "# edge\n" }): void {
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "first"], { cwd: dir, env: { ...process.env, ...AUTHOR } });
}

/** A folder's state, for "untouched": HEAD, branch, status, every file's hash (not .git's), and .git's inode. */
function snapshot(dir: string): Record<string, unknown> {
  const files: Record<string, string> = {};
  for (const name of (readdirSync(dir, { recursive: true }) as string[]).sort()) {
    if (name === ".git" || name.startsWith(`.git/`)) continue;
    const path = join(dir, name);
    if (statSync(path).isFile()) files[name] = createHash("sha1").update(readFileSync(path)).digest("hex").slice(0, 12);
  }
  return {
    head: gitOk(dir, "rev-parse", "HEAD"),
    branch: gitOk(dir, "branch", "--show-current"),
    status: gitOk(dir, "status", "--porcelain=v1", "-uall"),
    stash: gitOk(dir, "stash", "list"),
    gitInode: existsSync(join(dir, ".git")) ? lstatSync(join(dir, ".git")).ino : null,
    files,
  };
}

const nfc = (s: string) => s.normalize("NFC").toLowerCase();
const sameFolder = (a: string, b: string) => nfc(a).replace(/\/+$/, "") === nfc(b).replace(/\/+$/, "");

// ------------------------------------------------------------------ the app

async function openSettings(slate: Slate): Promise<void> {
  await slate.app.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const item of items) {
        if (item.accelerator === "CmdOrCtrl+,") return item;
        const found = item.submenu && find(item.submenu.items);
        if (found) return found;
      }
      return undefined;
    };
    find(Menu.getApplicationMenu()?.items ?? [])?.click();
  });
}

async function placeWindow(slate: Slate, index: number, of: number): Promise<void> {
  await slate.app.evaluate(
    ({ BrowserWindow, screen }, { index, of }) => {
      const area = screen.getPrimaryDisplay().workArea;
      const cols = of > 1 ? 2 : 1;
      const rows = Math.ceil(of / cols);
      const width = Math.floor(area.width / cols);
      const height = Math.floor(area.height / rows);
      BrowserWindow.getAllWindows()[0]?.setBounds({ x: area.x + (index % cols) * width, y: area.y + Math.floor(index / cols) * height, width, height });
    },
    { index, of },
  );
}

/** The first-run permissions screens, on macOS. */
async function pastFirstRun(page: Page): Promise<void> {
  if (process.platform !== "darwin") return;
  await expect(page.getByText("Before you start")).toBeVisible({ timeout: 30_000 });
  await page.locator("[data-action=not-now]").first().click();
  await page.locator("[data-action=not-now]").first().click();
  await page.getByRole("button", { name: "Choose…" }).click();
  await expect(page.getByText("3 of 3 done")).toBeVisible();
  await page.locator("[data-action=continue]").click();
}

/** Each send this worker made, when, and whether a repo went on or off the thread in the 2 minutes before. */
const sends: { at: number; text: string; afterRepo: boolean }[] = [];
/** When a repo last went on or off the open thread (Add folder, an agent's add, a removal). */
let repoChangedAt = 0;
const repoChanged = () => void (repoChangedAt = Date.now());

/** A message's anchor: its opening letters and digits, as the chat's drawn markdown keeps them. */
const anchorOf = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 60);

/** The anchor of the spec's last message, which a reply is looked for after by default. */
let lastSent = "";

/** Sends [text] as the operator; its anchor, for reading the replies after this message once later ones are sent. */
async function send(page: Page, text: string): Promise<string> {
  sends.push({ at: Date.now(), text, afterRepo: Date.now() - repoChangedAt < 120_000 });
  const anchor = (lastSent = anchorOf(text));
  const idea = page.locator("[data-action=idea]").filter({ visible: true });
  if ((await idea.count()) > 0) {
    await idea.first().fill(text);
    await idea.first().press("Enter");
  } else {
    await page.locator("[data-action=compose]").filter({ visible: true }).first().click();
    await page.keyboard.insertText(text);
    await page.locator("[data-action=send]").filter({ visible: true }).first().click();
  }
  return anchor;
}

/**
 * A turn that runs one shell command for 30 s, writing "start" to [marker] as it begins and "end" as it
 * finishes: the spec acts while it runs, and "end" proves the turn was not cut short. Python, not `sleep`,
 * which an operator's own Claude Code hooks may refuse.
 */
/** Where a long turn writes its marker: the OS temp folder, which every harness's sandbox lets the agent write. */
const longMarker = (harness: string, check: string) => join(tmpdir(), `cs-e2e-long-${harness}-${check}-${process.pid}-${Date.now()}.txt`);

const longTurn = (marker: string, token: string) =>
  [
    "A short release check. Run exactly this one shell command yourself, with your own shell tool, in the foreground, and wait for it to finish (it takes 30 seconds).",
    "Do not hand it to slatectl, a run session or the background: this check needs your turn to stay busy while it runs.",
    `python3 -c "import time, pathlib; p = pathlib.Path('${marker}'); p.write_text('start'); time.sleep(30); p.write_text('end')"`,
    `Then reply with ${token} and nothing else.`,
  ].join("\n");

/** Each time a reply was waited for with the chat scrolled off its foot (the jump-to-latest button showing), and when. */
const offFoot: string[] = [];

/**
 * The chat draws only the rows near its view, so a chat left off its foot (a deck closing and opening under it)
 * hides the newest replies from the page: it is brought back down first, and that it had to be is noted.
 */
async function toFoot(page: Page, token: string): Promise<void> {
  const jump = page.locator("[data-action=jump-to-latest]").filter({ visible: true });
  if ((await jump.count()) === 0) return;
  offFoot.push(`${new Date().toISOString().slice(11, 19)} waiting for ${token}`);
  await jump.first().click().catch(() => undefined);
  await page.waitForTimeout(500);
}

/**
 * The replies holding [token] after a message the spec sent: [after] is its anchor (what `send` returned), the last
 * send's by default, so an earlier turn's reply is never taken for this one's. A check that sends two messages and
 * reads the first one's reply passes the first's anchor. Every drawn reply when that message is not drawn.
 */
const replies = (page: Page, token: string, after: string = lastSent): Promise<string[]> =>
  page.evaluate(
    ({ token, sent }) => {
      const all = [...document.querySelectorAll<HTMLElement>("[data-message=user], [data-message=assistant]")];
      // Letters and digits only: the chat draws the message as markdown, so quotes and backticks do not survive.
      const squash = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, "");
      const mine = sent ? all.findLastIndex((m) => m.dataset.message === "user" && squash(m.innerText).includes(sent)) : -1;
      return all
        .slice(mine + 1)
        .filter((m) => m.dataset.message === "assistant")
        .map((m) => m.innerText.trim())
        .filter((text) => text.includes(token));
    },
    { token, sent: after },
  );

const working = (page: Page) => page.locator("[data-part=turn-status][data-working]");

async function awaitReply(page: Page, token: string): Promise<string> {
  const deadline = Date.now() + TURN_MS * 2;
  let quietSince = 0;
  let said = Date.now();
  while (Date.now() < deadline) {
    await toFoot(page, token);
    const done = await replies(page, token);
    if (done.length > 0 && (await working(page).count()) === 0) return done.at(-1)!;
    quietSince = (await working(page).count()) === 0 ? quietSince || Date.now() : 0;
    if (quietSince && Date.now() - quietSince > 45_000) {
      const last = await page.locator("[data-message=assistant], [data-message=error]").last().innerText().catch(() => "(no reply)");
      throw new Error(`the turn ended without ${token}: ${last.slice(0, 400)}`);
    }
    if (Date.now() - said > 60_000) (console.log(`  … still waiting for ${token}`), (said = Date.now()));
    await page.waitForTimeout(1_000);
  }
  throw new Error(`no ${token} reply within ${(TURN_MS * 2) / 1000}s`);
}

/** Waits until no turn has run for [quietMs]: a relaunch's own relay turn included. */
async function awaitIdle(page: Page, quietMs = 6_000): Promise<void> {
  const deadline = Date.now() + TURN_MS * 2;
  let since = 0;
  while (Date.now() < deadline) {
    if ((await working(page).count()) > 0) since = 0;
    else if (!since) since = Date.now();
    else if (Date.now() - since > quietMs) return;
    await page.waitForTimeout(500);
  }
  throw new Error("the thread never went idle");
}

/** What the engine answered this run's add_repo_to_thread calls (each pane's repo_request_result.json, the newest only). */
function repoResults(dataDir: string): Record<string, Record<string, unknown>> {
  const found: Record<string, Record<string, unknown>> = {};
  for (const name of readdirSync(dataDir, { recursive: true }) as string[]) {
    if (basename(name) !== "repo_request_result.json") continue;
    const text = readFileSync(join(dataDir, name), "utf8").replace(/^<!--.*-->\n/, "");
    try {
      const body = JSON.parse(text) as Record<string, unknown>;
      found[String(body.requestId)] = body;
    } catch {
      // Being written.
    }
  }
  return found;
}

function claudeTranscript(scratchRoot: string): Record<string, unknown>[] | null {
  const projects = join(homedir(), ".claude", "projects");
  const key = basename(scratchRoot);
  const dirs = existsSync(projects) ? readdirSync(projects).filter((d) => d.includes(key)) : [];
  const lines = dirs.flatMap((d) =>
    readdirSync(join(projects, d))
      .filter((f) => f.endsWith(".jsonl"))
      .flatMap((f) => readFileSync(join(projects, d, f), "utf8").split("\n").filter(Boolean)),
  );
  if (lines.length === 0) return null;
  return lines.flatMap((l) => {
    try {
      return [JSON.parse(l) as Record<string, unknown>];
    } catch {
      return [];
    }
  });
}

type Block = { type?: string; text?: string; content?: unknown; name?: string; id?: string; tool_use_id?: string };
const blocksOf = (entry: Record<string, unknown>): Block[] => {
  const content = (entry.message as { content?: unknown } | undefined)?.content;
  return typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? (content as Block[]) : [];
};
const textOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? (content as Block[]).map((b) => b.text ?? "").join("\n") : JSON.stringify(content ?? "");

/** The prompts claude's CLI received, in time order. */
function claudePrompts(scratchRoot: string): string[] | null {
  const entries = claudeTranscript(scratchRoot);
  if (!entries) return null;
  return entries
    .filter((e) => e.type === "user")
    .sort((a, b) => String(a.timestamp ?? "").localeCompare(String(b.timestamp ?? "")))
    .flatMap((e) => blocksOf(e).filter((b) => b.type === "text"))
    .map((b) => (b.text ?? "").replace(/\s+/g, " ").slice(0, 200));
}

/** What claude's calls of tool [tool] got back, word for word. */
function claudeToolResults(scratchRoot: string, tool: RegExp): string[] | null {
  const entries = claudeTranscript(scratchRoot);
  if (!entries) return null;
  const ids = new Set(entries.flatMap((e) => blocksOf(e).filter((b) => b.type === "tool_use" && tool.test(b.name ?? "")).map((b) => b.id)));
  return entries.flatMap((e) => blocksOf(e).filter((b) => b.type === "tool_result" && ids.has(b.tool_use_id)).map((b) => textOf(b.content).slice(0, 800)));
}

/** Opens every closed step in the chat, then the text of their outputs and every row. */
async function stepOutputs(page: Page): Promise<string> {
  for (let round = 0; round < 4; round++) {
    const opened = await page.evaluate(() => {
      let n = 0;
      for (const b of document.querySelectorAll<HTMLElement>("[data-row] [aria-expanded=false]")) {
        if (b.closest("[data-panel], [role=menu]")) continue;
        b.click();
        n += 1;
      }
      return n;
    });
    if (opened === 0) break;
    await page.waitForTimeout(800);
  }
  await page.waitForTimeout(2_500);
  return page.evaluate(() => {
    const pres = [...document.querySelectorAll<HTMLElement>("[data-row] pre")].map((p) => p.innerText);
    const rows = [...document.querySelectorAll<HTMLElement>("[data-row]")].map((r) => r.innerText);
    return [...pres, "==== every row ====", ...rows].join("\n----\n");
  });
}

/** Every thread record with the workspace it is stored under. */
function threadRows(dataDir: string): { workspace: string; record: Record<string, unknown> }[] {
  const file = join(dataDir, "commandslate.sqlite");
  if (!existsSync(file)) return [];
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5_000 });
  try {
    const rows = db.prepare("SELECT workspace, record FROM threads").all() as { workspace: string; record: string }[];
    return rows.map((r) => ({ workspace: r.workspace, record: JSON.parse(r.record) as Record<string, unknown> }));
  } finally {
    db.close();
  }
}

const foldersOf = (record: Record<string, unknown> | undefined): string[] => (Array.isArray(record?.folders) ? (record.folders as string[]) : []);
const worktreesOf = (record: Record<string, unknown> | undefined): { folder: string; path: string; branch?: string }[] =>
  Array.isArray(record?.worktrees) ? (record.worktrees as { folder: string; path: string; branch?: string }[]) : [];

/** Where the thread's tool server resolves a relative path: its MCP session's working directory, the newest. */
function toolCwd(dataDir: string, threadId: string): string | null {
  const dir = join(dataDir, "workspace-mcp", "sessions");
  if (!existsSync(dir)) return null;
  const found = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .flatMap((f) => {
      try {
        const r = JSON.parse(readFileSync(join(dir, f), "utf8")) as { environment?: Record<string, string>; workingDirectory?: string; mintedAt?: number };
        return r.environment?.WORKSPACE_PANE_ID === threadId && r.workingDirectory ? [r] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => (b.mintedAt ?? 0) - (a.mintedAt ?? 0));
  return found[0]?.workingDirectory ?? null;
}

/**
 * For each send made after a repo change: how long from the operator's send to the engine writing the turn into
 * the chat log, and to the agent's first output after it. Null where the turn never reached a chat log.
 */
function repoTurnLatency(dataDir: string): { text: string; toLog: number | null; toAgent: number | null; file?: string }[] {
  const ms = (ts: string) => Date.parse(ts.replace(/(\.\d{3})\d*/, "$1"));
  const logs = (readdirSync(join(dataDir, "workspaces"), { recursive: true }) as string[])
    .filter((f) => f.endsWith(".ndjson") && f.includes(`${"chat"}`))
    .map((f) => ({ file: f, lines: readFileSync(join(dataDir, "workspaces", f), "utf8")
        .split("\n")
        .flatMap((l) => {
          // A log still being written can end in half a line.
          try {
            return [JSON.parse(l) as Record<string, string>];
          } catch {
            return [];
          }
        }),
    }));
  return sends
    .filter((s) => s.afterRepo)
    .map((s) => {
      for (const { file, lines } of logs) {
        const i = lines.findIndex((e) => e.kind === "turn" && e.role === "user" && e.text === s.text);
        if (i < 0) continue;
        const logged = ms(lines[i]!.ts!);
        const first = lines.slice(i + 1).find((e) => e.kind === "raw" && ms(e.ts!) >= logged);
        return { text: s.text.slice(0, 60), toLog: Math.round((logged - s.at) / 100) / 10, toAgent: first ? Math.round((ms(first.ts!) - s.at) / 100) / 10 : null, file: basename(file) };
      }
      return { text: s.text.slice(0, 60), toLog: null, toAgent: null };
    });
}

// ------------------------------------------------------------------ one harness

for (const harness of HARNESSES) {
  test(`release 0.1.4 edges on ${harness}`, async ({}, info) => {
    test.skip(![...GROUPS].some((g) => g !== "issues"), "no per-harness group picked");
    const scratch = makeScratch();
    const slate = new Slate(scratch);
    const report: Report = { harness, scratch: scratch.root, checks: [] };
    sends.length = 0;
    repoChangedAt = 0;
    const dir = join(out, "release-edges", harness);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const file = join(out, "release-edges", `${harness}.json`);
    const save = () => writeFileSync(file, JSON.stringify(report, null, 2));
    let shots = 0;
    const shot = async (name: string): Promise<string> => {
      shots += 1;
      const path = join(dir, `${String(shots).padStart(2, "0")}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 80)}.png`);
      await slate.page.screenshot({ path, animations: "disabled", caret: "hide" }).catch(() => undefined);
      await info.attach(`${harness} ${shots} ${name}`, { path, contentType: "image/png" }).catch(() => undefined);
      return path;
    };
    const check = async (name: string, body: (evidence: string[]) => Promise<void>): Promise<boolean> => {
      const c: Check = { name, ok: false, evidence: [] };
      report.checks.push(c);
      console.log(`${harness} · ${name}: …`);
      try {
        await body(c.evidence);
        c.ok = true;
      } catch (e) {
        c.error = (e instanceof Error ? e.message : String(e)).slice(0, 2_000);
      }
      c.shot = await shot(`${name}${c.ok ? "" : " FAILED"}`);
      console.log(`${harness} · ${name}: ${c.ok ? "pass" : `FAIL: ${c.error?.split("\n")[0]}`}`);
      save();
      return c.ok;
    };
    const spa = await serveSpa();
    // A folder under the operator's home, for the ~/ path: removed at the end.
    const homeBase = join(homedir(), ".cs-e2e-edges", basename(scratch.root));
    try {
      await slate.launch(AUTHOR);
      await placeWindow(slate, HARNESSES.indexOf(harness), HARNESSES.length);
      const { page } = slate;
      await pastFirstRun(page);
      const addFolder = page.locator("[data-action=repo-add-folder]").filter({ visible: true });
      await expect(addFolder).toBeVisible({ timeout: 60_000 });

      // The harness, its quickest model, full access: on the first thread, and on each new thread a check opens,
      // which otherwise starts on the app's default agent.
      const pickHarness = async (): Promise<void> => {
        await page.locator("[data-action=model]").filter({ visible: true }).first().click();
        const tab = page.locator(`[data-tab="${harness}"]`);
        if ((await tab.count()) === 0 || (await tab.getAttribute("aria-disabled")) === "true") {
          report.skipped = `${harness} cannot run here: ${(await tab.getAttribute("title").catch(() => null)) ?? "no tab in the model menu"}`;
          await shot("harness unavailable");
          test.skip(true, report.skipped);
        }
        await tab.click();
        const options = page.locator(`[role=option][data-agent="${harness}"]:not([aria-disabled=true])`);
        if ((await options.count()) === 0) {
          report.skipped = `${harness} is not installed or signed in (no model to pick)`;
          await shot("harness not signed in");
          test.skip(true, report.skipped);
        }
        const quick = options.filter({ hasText: /haiku|mini|fast|flash|lite/i });
        const pick = (await quick.count()) > 0 ? quick.first() : options.first();
        report.model = (await pick.getAttribute("data-model")) ?? (await pick.innerText());
        await pick.click();
        const full = page.locator("[data-menu-layer] [data-action=access-full]");
        await page.waitForTimeout(500);
        if ((await full.count()) === 0) await page.locator("[data-action=model]").filter({ visible: true }).first().click();
        await full.click();
        await page.keyboard.press("Escape");
      };
      await pickHarness();
      save();

      const strip = () => page.locator("[data-action=repo-strip]").filter({ visible: true }).first();
      /** The operator's Add folder (or the strip's Choose folder once the thread has one), the dialog answering with [folder]. */
      const choose = async (folder: string) => {
        await slate.app.evaluate((_, f) => void (process.env.CS_DESKTOP_PICK = f), folder);
        if ((await addFolder.count()) > 0) await addFolder.first().click();
        else {
          await strip().click();
          await page.locator("[data-action=repo-choose-folder]").filter({ visible: true }).first().click();
        }
        repoChanged();
      };
      /** The refusal said under the composer (or a notice), if one shows within [ms]. */
      const refusalShown = async (ms = 15_000): Promise<string | null> => {
        const said = page.locator("[class*=refusal], [data-notice=error]").filter({ visible: true });
        try {
          await expect(said.first()).toBeVisible({ timeout: ms });
          return (await said.first().innerText()).trim();
        } catch {
          return null;
        }
      };
      /** The open thread's record: the home thread with [folder] on it, else the newest home thread. */
      let threadId: string | undefined;
      const record = (id = threadId) => threadRows(scratch.data).find((r) => r.record.id === id)?.record;
      const onThread = (folder: string, id = threadId) => foldersOf(record(id)).some((f) => sameFolder(f, realpathSync(folder)));
      const findThread = (folder: string) =>
        threadRows(scratch.data).find((r) => foldersOf(r.record).some((f) => sameFolder(f, realpathSync(folder))))?.record.id as string | undefined;
      /** The checkout the thread works [folder] in: its worktree, else the folder itself. */
      const checkoutOf = (folder: string, id = threadId) => worktreesOf(record(id)).find((w) => sameFolder(w.folder, realpathSync(folder)))?.path ?? folder;
      const chipCount = async () => Number(((await strip().innerText().catch(() => "")).match(/(\d+) repos?/) ?? [])[1] ?? 0);
      const pageSays = (re: RegExp) => page.evaluate((src) => new RegExp(src, "i").test(document.body.innerText), re.source);

      /** One add_repo_to_thread call by the agent, its reply, and the engine's answer when the call was raised. */
      const agentAdd = async (repo: string, token: string, raised = true) => {
        const before = Object.keys(repoResults(scratch.data));
        await send(
          page,
          [
            "A short release check. Call your CommandSlate add_repo_to_thread tool exactly once, with",
            `repo: ${JSON.stringify(repo)}`,
            'reason: "release edge check"',
            "Do nothing else: no shell commands, no mkdir, no git, and do not call it again whatever it answers.",
            `Then reply with ${token} followed by the tool result's status, its detail or summary word for word, and its "initialised" field (or none), and nothing else.`,
          ].join("\n"),
        );
        const reply = await awaitReply(page, token);
        repoChanged();
        let answer: Record<string, unknown> | undefined;
        if (raised) {
          await expect
            .poll(() => (answer = Object.values(repoResults(scratch.data)).find((r) => !before.includes(String(r.requestId)))), { timeout: 30_000 })
            .toBeTruthy();
        }
        await awaitIdle(page);
        return { reply, answer };
      };

      // ============================================================== FOLDERS
      if (GROUPS.has("folders")) {
        const leafA = "My Ünïcode Repo – MixedCase ✓";
        const folderA = join(scratch.root, leafA);
        repoWithCommit(folderA, { "README.md": "# unicode\n" });
        const addedA = await check("a. spaces+unicode+MixedCase folder: added, spelt as on disk", async (ev) => {
          await choose(folderA);
          await expect.poll(() => (threadId = findThread(folderA)), { timeout: 30_000 }).toBeTruthy();
          ev.push(`thread ${threadId} folders=${JSON.stringify(foldersOf(record()))} worktrees=${JSON.stringify(worktreesOf(record()))}`);
          const disk = readdirSync(scratch.root).find((n) => n.normalize("NFC") === leafA.normalize("NFC"))!;
          ev.push(`on disk: ${JSON.stringify(disk)}`);
          await expect(strip()).toContainText("1 repo", { timeout: 20_000 });
          await strip().click();
          const menu = page.locator("[role=menu]").filter({ visible: true }).last();
          await expect(menu).toBeVisible();
          const shown = (await menu.innerText()).normalize("NFC");
          ev.push(`repo menu: ${JSON.stringify(shown.replace(/\s+/g, " ").slice(0, 300))}`);
          await shot("a repo menu");
          await page.keyboard.press("Escape");
          expect(shown, "the menu names the folder as spelt on disk").toContain(disk.normalize("NFC"));
        });

        // b. Symlinks.
        const linkData = join(scratch.root, "link-to-data");
        const linkWt = join(scratch.root, "link-into-worktrees");
        const linkPlain = join(scratch.root, "link-to-plain");
        const plainTarget = join(scratch.root, "plain-target");
        mkdirSync(join(scratch.worktrees, "some-thread"), { recursive: true });
        symlinkSync(scratch.data, linkData);
        symlinkSync(join(scratch.worktrees, "some-thread"), linkWt);
        repoWithCommit(plainTarget);
        symlinkSync(plainTarget, linkPlain);
        const noGitInApp = () => {
          for (const p of [join(scratch.data, ".git"), join(scratch.worktrees, ".git"), join(scratch.worktrees, "some-thread", ".git")])
            expect(existsSync(p), `${p} must not exist`).toBe(false);
        };
        await check("b. symlink into data folder / worktrees root refused (no .git); symlink to a plain repo added", async (ev) => {
          for (const link of [linkData, linkWt]) {
            const count = await chipCount();
            await choose(link);
            const said = await refusalShown();
            ev.push(`${basename(link)} -> ${realpathSync(link)}: shown ${JSON.stringify(said)}`);
            expect(said ?? "", `${basename(link)} refused with why`).toMatch(/own data folder|holds CommandSlate's own folders|worktrees folder/);
            await expect(page.locator("[data-action=repo-init]")).toHaveCount(0);
            expect(await chipCount()).toBe(count);
          }
          noGitInApp();
          ev.push("no .git in the data folder, the worktrees root or some-thread");
          if (!threadId) threadId = findThread(plainTarget);
          await choose(linkPlain);
          await expect.poll(() => (threadId ??= findThread(plainTarget)) && onThread(plainTarget), { timeout: 30_000 }).toBe(true);
          ev.push(`link-to-plain on the thread as ${foldersOf(record()).find((f) => sameFolder(f, plainTarget))}`);
          const agent = await agentAdd(linkData, "LINK-DATA-DONE");
          ev.push(`agent add of ${linkData}: ${JSON.stringify(agent.answer).slice(0, 400)}; reply ${agent.reply.slice(0, 200)}`);
          expect(agent.answer?.status).toBe("failed");
          expect(String(agent.answer?.detail)).toMatch(/own data folder/);
          noGitInApp();
        });

        // c. A repo with no commits.
        const folderC = join(scratch.root, `empty-${harness}`);
        mkdirSync(folderC);
        execFileSync("git", ["init", "-q"], { cwd: folderC });
        const addedC = await check("c. git-init'd repo with no commits: added (no init question)", async (ev) => {
          await choose(folderC);
          await expect(page.locator("[data-action=repo-init]")).toHaveCount(0, { timeout: 3_000 });
          await expect.poll(() => (threadId ??= findThread(folderC)) && onThread(folderC), { timeout: 30_000 }).toBe(true);
          ev.push(`on the thread; checkout ${checkoutOf(folderC)}; worktrees=${JSON.stringify(worktreesOf(record()))}`);
          const said = await refusalShown(3_000);
          ev.push(`shown: ${JSON.stringify(said)}`);
          expect(said ?? "", "no error about the unborn HEAD").not.toMatch(/unborn|HEAD|does not have any commits|bad revision/i);
        });

        // d. A repo with commits and a dirty tree.
        const folderD = join(scratch.root, `dirty-${harness}`);
        repoWithCommit(folderD, { "tracked.txt": "one\n", "other.txt": "two\n" });
        writeFileSync(join(folderD, "tracked.txt"), "one\nchanged by the operator\n");
        writeFileSync(join(folderD, "untracked.txt"), "new\n");
        execFileSync("git", ["add", "other.txt"], { cwd: folderD });
        writeFileSync(join(folderD, "other.txt"), "two\nstaged then changed\n");
        const beforeD = snapshot(folderD);
        await check("d. repo with commits and a dirty tree: added, its files untouched", async (ev) => {
          ev.push(`before: ${JSON.stringify(beforeD)}`);
          await choose(folderD);
          await expect.poll(() => (threadId ??= findThread(folderD)) && onThread(folderD), { timeout: 30_000 }).toBe(true);
          await page.waitForTimeout(3_000);
          const after = snapshot(folderD);
          ev.push(`after:  ${JSON.stringify(after)}`);
          ev.push(`checkout ${checkoutOf(folderD)}`);
          expect(after).toEqual(beforeD);
        });

        // e. The same folder again.
        await check("e. same folder twice (picker, picker, agent): no duplicate", async (ev) => {
          const count = await chipCount();
          await choose(folderD);
          const said = await refusalShown(8_000);
          ev.push(`picker again: shown ${JSON.stringify(said)}; chip ${count} -> ${await chipCount()}`);
          const dupes = foldersOf(record()).filter((f) => sameFolder(f, realpathSync(folderD)));
          expect(dupes, "the folder once in the record").toHaveLength(1);
          expect(await chipCount()).toBe(count);
          const agent = await agentAdd(folderD, "DUP-DONE", false);
          ev.push(`agent: ${agent.reply.slice(0, 300)}`);
          const results = harness === "claude" ? claudeToolResults(scratch.root, /add_repo_to_thread$/) : null;
          if (results) ev.push(`claude tool result: ${results.at(-1)?.slice(0, 400)}`);
          expect(`${agent.reply} ${results?.at(-1) ?? ""}`).toMatch(/already_on_thread|already on/i);
          expect(foldersOf(record()).filter((f) => sameFolder(f, realpathSync(folderD)))).toHaveLength(1);
          expect(snapshot(folderD), "still untouched").toEqual(beforeD);
        });

        // The agent works in a and c.
        if (addedA || addedC)
          await check("a+c. agent commits in the unicode folder and the no-commit repo", async (ev) => {
            const where = [addedA && [leafA, folderA], addedC && [basename(folderC), folderC]].filter(Boolean) as [string, string][];
            await send(
              page,
              [
                "A short release check. On this thread are these repos (your briefing says where each is checked out):",
                ...where.map(([leaf, f]) => `- ${leaf}: checked out at ${checkoutOf(f)}`),
                `In each of those checkouts, create the file edge.txt holding exactly the line: edge from ${harness}`,
                'then git add edge.txt and commit it with the message "add edge". Quote paths, they have spaces. Do nothing else,',
                "except: if a hook refuses the commit until the branch is named, name it with your CommandSlate name_branch tool and commit again.",
                "When both commits are made, reply with EDGES-DONE and nothing else.",
              ].join("\n"),
            );
            ev.push(`reply: ${(await awaitReply(page, "EDGES-DONE")).slice(0, 200)}`);
            for (const [leaf, f] of where) {
              const at = [checkoutOf(f), f].find((p) => existsSync(join(p, "edge.txt")));
              ev.push(`${leaf}: edge.txt in ${at ?? "(nowhere)"}`);
              expect(at, `${leaf}/edge.txt`).toBeTruthy();
              const log = gitOk(at!, "log", "--format=%h %s", "--", "edge.txt") ?? "";
              ev.push(`${leaf}: git log -- edge.txt: ${log || "(none)"}; HEAD ${gitOk(at!, "rev-parse", "--abbrev-ref", "HEAD")}`);
              expect(log).not.toBe("");
            }
            const unborn = await pageSays(/unborn|does not have any commits yet|ambiguous argument 'HEAD'/);
            ev.push(`unborn-HEAD text in the chat: ${unborn}`);
            expect(unborn).toBe(false);
          });

        // f. Agent paths.
        await check("f. agent relative path: resolved against the tool's folder, added", async (ev) => {
          const target = join(scratch.root, `rel-${harness}`);
          mkdirSync(target);
          const cwd = threadId ? toolCwd(scratch.data, threadId) : null;
          ev.push(`tool server cwd: ${cwd}`);
          expect(cwd, "the thread's MCP session names its working directory").toBeTruthy();
          const rel = relative(cwd!, target);
          ev.push(`relative path given: ${rel}`);
          const { answer, reply } = await agentAdd(rel.startsWith(".") ? rel : `./${rel}`, "REL-DONE");
          ev.push(`engine: ${JSON.stringify(answer).slice(0, 400)}; reply ${reply.slice(0, 200)}`);
          expect(answer?.status).toBe("added");
          expect(sameFolder(String(answer?.repo), realpathSync(target)), `${answer?.repo} is ${target}`).toBe(true);
          expect(existsSync(join(target, ".git"))).toBe(true);
        });
        await check("f. agent ~/ path: added", async (ev) => {
          const target = join(homeBase, `home-${harness}`);
          mkdirSync(target, { recursive: true });
          const given = `~/${relative(homedir(), target)}`;
          const { answer, reply } = await agentAdd(given, "TILDE-DONE");
          ev.push(`given ${given}; engine: ${JSON.stringify(answer).slice(0, 400)}; reply ${reply.slice(0, 200)}`);
          expect(answer?.status).toBe("added");
          expect(sameFolder(String(answer?.repo), realpathSync(target))).toBe(true);
          expect(existsSync(join(homedir(), ".git")), "no ~/.git").toBe(false);
        });
        await check("f. agent missing path: refused, nothing made", async (ev) => {
          const target = join(scratch.root, `missing-${harness}`, "deeper");
          const { answer, reply } = await agentAdd(target, "MISSING-DONE");
          ev.push(`engine: ${JSON.stringify(answer).slice(0, 400)}; reply ${reply.slice(0, 200)}`);
          expect(answer?.status).toBe("failed");
          expect(String(answer?.detail)).toMatch(/not a folder/);
          expect(existsSync(dirname(target)), "no folder made").toBe(false);
        });
        await check("f. agent path to a file: refused, no stray .git", async (ev) => {
          const target = join(scratch.root, `a-file-${harness}.txt`);
          writeFileSync(target, "a file\n");
          const { answer, reply } = await agentAdd(target, "FILE-DONE");
          ev.push(`engine: ${JSON.stringify(answer).slice(0, 400)}; reply ${reply.slice(0, 200)}`);
          expect(answer?.status).toBe("failed");
          expect(String(answer?.detail)).toMatch(/not a folder/);
          expect(existsSync(join(scratch.root, ".git")), `${scratch.root}/.git`).toBe(false);
          expect(readFileSync(target, "utf8")).toBe("a file\n");
        });

        // g. Another thread's worktree.
        await check("g. another thread's worktree (under the worktrees root): refused", async (ev) => {
          const src = join(scratch.root, `other-src-${harness}`);
          repoWithCommit(src);
          const wt = join(scratch.worktrees, "cs-other", `other-src-${harness}`);
          mkdirSync(dirname(wt), { recursive: true });
          execFileSync("git", ["worktree", "add", "-q", "-b", "other-thread", wt], { cwd: src });
          const head = git(wt, "rev-parse", "HEAD");
          await choose(wt);
          const said = await refusalShown();
          ev.push(`picker: shown ${JSON.stringify(said)}`);
          expect(said ?? "").toMatch(/worktrees folder|own folders|own data folder/);
          const { answer, reply } = await agentAdd(wt, "OTHER-WT-DONE");
          ev.push(`agent: engine ${JSON.stringify(answer).slice(0, 400)}; reply ${reply.slice(0, 200)}`);
          expect(answer?.status).toBe("failed");
          expect(String(answer?.detail)).toMatch(/worktrees folder/);
          expect(git(wt, "rev-parse", "HEAD")).toBe(head);
          expect(onThread(wt)).toBe(false);
        });

        // h. A folder taken off mid-turn.
        await check("h. folder removed while a turn runs: the turn finishes (claude told after)", async (ev) => {
          await awaitIdle(page);
          const leafD = basename(folderD);
          const errorsBefore = await page.locator("[data-message=error]").count();
          const marker = longMarker(harness, "h");
          await send(page, longTurn(marker, "SLEPT-DONE"));
          await expect.poll(() => (existsSync(marker) ? readFileSync(marker, "utf8") : ""), { timeout: TURN_MS }).toBe("start");
          ev.push(`the command started (${marker} = start); turn working: ${(await working(page).count()) > 0}`);
          await strip().click();
          await page.locator("[data-action=repo-edit]").filter({ visible: true }).first().click();
          const row = page.locator(`[data-panel=thread-repos] [data-repo="${leafD}"] [data-action=thread-repo-toggle]`);
          await row.click();
          await page.locator("[data-action=thread-repos-save]").click();
          const confirm = page.locator("[role=dialog] [data-action=confirm]");
          if (await confirm.isVisible({ timeout: 3_000 }).catch(() => false)) await confirm.click();
          await expect.poll(() => onThread(folderD), { timeout: 30_000 }).toBe(false);
          repoChanged();
          ev.push(`${leafD} off the thread at ${new Date().toISOString()}; turn still working: ${(await working(page).count()) > 0}`);
          await shot("h removed mid-turn");
          expect(readFileSync(marker, "utf8"), "removed while the command still ran").toBe("start");
          const reply = await awaitReply(page, "SLEPT-DONE");
          ev.push(`reply: ${reply.slice(0, 200)}; ${marker} = ${readFileSync(marker, "utf8")}`);
          expect(readFileSync(marker, "utf8"), "the command ran to its end: the turn was not killed").toBe("end");
          const errors = await page.locator("[data-message=error]").allInnerTexts();
          ev.push(`error rows: ${JSON.stringify(errors.slice(errorsBefore))}`);
          expect(errors.length, "no error row from the turn").toBe(errorsBefore);
          expect(snapshot(folderD), "the folder itself untouched").toEqual(beforeD);
          if (harness === "claude") {
            await awaitIdle(page, 10_000);
            const relay = await page.locator("[data-message=relay]").allInnerTexts();
            const prompts = claudePrompts(scratch.root) ?? [];
            const told = [...relay, ...prompts].find((t) => t.includes(`took ${leafD} off this thread`));
            ev.push(`claude told: ${told ? JSON.stringify(told.slice(0, 200)) : "(not found)"}`);
            expect(told, "claude hears the folder went").toBeTruthy();
          }
        });
        await check("h. Add folder then two quick messages: both reach the agent, in order", async (ev) => {
          await awaitIdle(page);
          const folder = join(scratch.root, `two-${harness}`);
          repoWithCommit(folder);
          await choose(folder);
          const first = await send(page, "Release check, first of two messages. Reply with exactly TWO-ALPHA and nothing else.");
          await send(page, "Release check, second of two messages. Reply with exactly TWO-BRAVO and nothing else.");
          ev.push(`sent both at ${new Date().toISOString()}`);
          await expect.poll(() => onThread(folder), { timeout: 30_000 }).toBe(true);
          const bravo = await awaitReply(page, "TWO-BRAVO");
          // TWO-ALPHA answers the first message, so it is read after that one, not after the second.
          const alpha = await replies(page, "TWO-ALPHA", first);
          ev.push(`alpha replies: ${JSON.stringify(alpha)}; bravo: ${bravo.slice(0, 100)}`);
          const order = await page.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>("[data-message=user], [data-message=assistant]")]
              .map((m) => `${m.dataset.message}:${m.innerText.replace(/\s+/g, " ").slice(0, 60)}`)
              .filter((t) => /TWO-(ALPHA|BRAVO)|first of two|second of two/.test(t)),
          );
          ev.push(`order in the chat: ${JSON.stringify(order)}`);
          expect(alpha.length, "TWO-ALPHA answered").toBeGreaterThan(0);
          const ia = order.findIndex((t) => t.startsWith("assistant:") && t.includes("TWO-ALPHA"));
          const ib = order.findIndex((t) => t.startsWith("assistant:") && t.includes("TWO-BRAVO"));
          expect(ia).toBeGreaterThanOrEqual(0);
          expect(ia, "ALPHA answered before BRAVO").toBeLessThan(ib);
          if (harness === "claude") {
            const prompts = (claudePrompts(scratch.root) ?? []).filter((p) => /of two messages/.test(p));
            ev.push(`claude received: ${JSON.stringify(prompts)}`);
            expect(prompts.findIndex((p) => p.includes("first")), "first before second in claude's transcript").toBeLessThan(prompts.findIndex((p) => p.includes("second")));
          }
        });
      }

      // ============================================================== CANVAS
      if (GROUPS.has("canvas")) {
        await awaitIdle(page).catch(() => undefined);
        type Frame = { id?: string; size?: string; url: string | null; loads: unknown; trail: unknown };
        const read = (): Promise<Frame[]> =>
          page.evaluate(async () => {
            const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<null>((done) => setTimeout(() => done(null), ms))]);
            const frames = [...document.querySelectorAll<HTMLElement>("[data-frame]")];
            return Promise.all(
              frames.map(async (f) => {
                const view = f.querySelector("webview") as (HTMLElement & { getURL(): string; executeJavaScript(code: string): Promise<unknown> }) | null;
                let url: string | null = null;
                let loads: unknown = null;
                let trail: unknown = null;
                try {
                  url = view?.getURL() ?? null;
                  loads = view ? await within(view.executeJavaScript("sessionStorage.getItem('loads')"), 5_000) : null;
                  trail = view ? await within(view.executeJavaScript("sessionStorage.getItem('trail')"), 5_000) : null;
                } catch (e) {
                  loads = `error: ${String(e)}`;
                }
                return { id: f.dataset.frame, size: f.dataset.size, url, loads, trail };
              }),
            );
          });
        /** Clicks [id] in the phone frame's page, as the operator would there. */
        const clickInPhone = (id: string) =>
          page.evaluate(async (id) => {
            const view = document.querySelector("[data-frame][data-size=phone] webview") as (HTMLElement & { executeJavaScript(code: string): Promise<unknown> }) | null;
            if (!view) throw new Error("no phone frame");
            await view.executeJavaScript(`document.getElementById(${JSON.stringify(id)}).click()`);
          }, id);
        /** Waits for every frame to satisfy [ok], then watches 5 s for any change (a storm or ping-pong). */
        const settle = async (ok: (f: Frame) => boolean, ev: string[], label: string) => {
          let frames = await read();
          const deadline = Date.now() + 20_000;
          while (Date.now() < deadline && !(frames.length > 0 && frames.every(ok))) {
            await page.waitForTimeout(400);
            frames = await read();
          }
          const settled = JSON.stringify(frames.map((f) => [f.id, f.url, f.loads]));
          const changes: string[] = [];
          for (let i = 0; i < 10; i++) {
            await page.waitForTimeout(500);
            const now = JSON.stringify((await read()).map((f) => [f.id, f.url, f.loads]));
            if (now !== settled) changes.push(now);
          }
          ev.push(`${label}: ${JSON.stringify(frames)}`);
          if (changes.length) ev.push(`${label}: CHANGED while watched: ${changes.slice(0, 3).join(" | ")}`);
          for (const f of frames) expect(ok(f), `${label}: ${f.id} (${f.size}) at ${f.url}`).toBe(true);
          expect(new Set(frames.map((f) => f.url)).size, `${label}: every frame on one URL`).toBe(1);
          expect(changes, `${label}: no change after settling`).toEqual([]);
          return frames;
        };
        const sized = await check("canvas set up: agent lays the page out at phone, tablet, laptop", async (ev) => {
          await send(
            page,
            [
              "A short check, with your CommandSlate browser tools, one call at a time:",
              `1. open_in_browser with url ${spa.url}`,
              `2. browser_sizes with url ${spa.url} and sizes ["phone", "tablet", "laptop"]`,
              "Then reply with SIZES-UP and nothing else.",
            ].join("\n"),
          );
          ev.push(`reply: ${(await awaitReply(page, "SIZES-UP")).slice(0, 200)}`);
          await settle((f) => String(f.loads) === "1" && (f.url ?? "").startsWith(spa.url), ev, "laid out");
        });
        if (sized) {
          await check("i. hash, replaceState and a server 302 in the phone frame: one URL everywhere, loads counted", async (ev) => {
            const hits0 = spa.hits.length;
            await clickInPhone("hash");
            await settle((f) => /#h\d+$/.test(f.url ?? "") && String(f.loads) === "1", ev, "after hash");
            await clickInPhone("replace");
            await settle((f) => /\?r=\d+/.test(f.url ?? "") && String(f.loads) === "1", ev, "after replaceState");
            ev.push(`server hits for in-page changes: ${spa.hits.length - hits0}`);
            expect(spa.hits.length - hits0, "an in-page change loads nothing").toBe(0);
            const hits1 = spa.hits.length;
            await clickInPhone("redir");
            const frames = await settle((f) => /\/new$/.test(new URL(f.url ?? "http://x/").pathname) && Number(f.loads) >= 2, ev, "after 302");
            const got = spa.hits.slice(hits1).map((h) => h.split(" ").slice(1).join(" "));
            ev.push(`server hits for the redirect: ${JSON.stringify(got)}`);
            await shot("i canvas after the redirect");
            for (const f of frames) expect(String(f.loads), `${f.id} loaded once for the redirect`).toBe("2");
            expect(got.length, `at most one /old and one /new per frame (${frames.length} frames)`).toBeLessThanOrEqual(frames.length * 2);
          });
          await check("j. browser_act by frame id (frame-2) and an unknown frame name", async (ev) => {
            const before = await read();
            await send(
              page,
              [
                "Another short check with your CommandSlate browser tools, one call at a time:",
                '1. browser_read with frame "frame-2", to find the ref of the button labelled Go.',
                '2. browser_act with frame "frame-2": click that Go button by its ref.',
                '3. browser_act with frame "watch-9": click the same ref. It is expected to fail.',
                "Then reply with FRAMES-DONE, then the frame id and size the step 2 result reports, then the step 3 result's error text word for word, and nothing else.",
              ].join("\n"),
            );
            const reply = await awaitReply(page, "FRAMES-DONE");
            ev.push(`reply: ${reply.slice(0, 500)}`);
            const frames = await settle((f) => /[?&]q=\d+/.test(f.url ?? ""), ev, "after Go in frame-2");
            for (const f of frames) expect(String(f.loads), `${f.id} not reloaded`).toBe(String(before.find((b) => b.id === f.id)?.loads));
            const outputs = await stepOutputs(page);
            writeFileSync(join(dir, "j-step-outputs.txt"), outputs);
            const acts = harness === "claude" ? claudeToolResults(scratch.root, /browser_act$/) : null;
            if (acts) ev.push(`claude browser_act results: ${JSON.stringify(acts.slice(-2))}`);
            const said = `${outputs}\n${(acts ?? []).join("\n")}\n${reply}`;
            const named = said.match(/frame\\*"?\s*[:=]\s*\\*"?frame-2\b[^\n]{0,80}/i);
            ev.push(`frame-2 named: ${named?.[0] ?? "(only in the reply)"}`);
            expect(named || /frame-2/.test(reply) ? true : false, "the result names frame-2").toBe(true);
            const unknown = said.match(/There is no frame \\*"watch-9\\*"[^\n]{0,200}/);
            ev.push(`unknown frame error: ${unknown?.[0] ?? "(not found)"}`);
            expect(unknown, 'the clear "There is no frame" error').toBeTruthy();
          });
          await check("k. Browser closed, then an unframed browser_read: answered, no 6 s refusal", async (ev) => {
            const tabs = page.locator("[data-tab=browser], [data-tab^='browser:']");
            ev.push(`browser tabs before: ${await tabs.count()}`);
            const close = page.locator("[data-close=browser], [data-close^='browser:']");
            while ((await close.count()) > 0) await close.first().click({ force: true });
            await expect(tabs).toHaveCount(0, { timeout: 10_000 });
            await expect(page.locator("[data-frame]")).toHaveCount(0, { timeout: 10_000 });
            ev.push("Browser closed: no tab, no frame on screen");
            await shot("k browser closed");
            // j's turn fully over (no relay turn after it) before k's message goes, so k's is a turn of its own.
            await awaitIdle(page, 3_000);
            const offBefore = offFoot.length;
            const started = Date.now();
            await send(page, "Another short check: call your CommandSlate browser_read tool once, with no frame argument. Then reply with READ-DONE, the result's status, and the page's title, and nothing else.");
            const reply = await awaitReply(page, "READ-DONE");
            ev.push(`reply after ${Math.round((Date.now() - started) / 1000)}s: ${reply.slice(0, 300)}`);
            // The Browser closing and the agent's read bringing it back resize the chat twice; note when that left it off its foot.
            ev.push(`chat off its foot while waiting: ${offFoot.slice(offBefore).join("; ") || "never"}`);
            const reads = harness === "claude" ? claudeToolResults(scratch.root, /browser_read$/) : null;
            if (reads) ev.push(`claude browser_read result: ${reads.at(-1)?.slice(0, 300)}`);
            ev.push(`browser tabs after: ${await tabs.count()}, frames: ${await page.locator("[data-frame]").count()}`);
            const text = `${reply}\n${reads?.at(-1) ?? ""}`;
            expect(text).not.toMatch(/has no page up yet|did not come up|unavailable|timeout/i);
            expect(text).toMatch(/Sizes check/);
          });
        }
      }

      // ============================================================== MOVE
      if (GROUPS.has("move")) {
        await awaitIdle(page).catch(() => undefined);
        const project = `Edges ${harness}`;
        const made = await check("m. setup: a project to drag onto, and a fresh project-less thread with an Add-folder repo and a commit", async (ev) => {
          await firstSpace(page, project);
          ev.push(`project ${project} made`);
          await page.locator("[data-action=rail-threads]").click();
          await page.locator("[data-action=threads-section-new], [data-action=threads-section-empty]").filter({ visible: true }).first().click();
          await expect(addFolder).toBeVisible({ timeout: 30_000 });
          await pickHarness();
          await expect(addFolder).toBeVisible({ timeout: 30_000 });
        });
        const folderM = join(scratch.root, `move-me-${harness}`);
        mkdirSync(folderM);
        writeFileSync(join(folderM, "notes.txt"), "the operator's own file\n");
        let mThread: string | undefined;
        let beforeM: Record<string, unknown> = {};
        const homeOf = () => threadRows(scratch.data).find((r) => r.record.id === mThread)?.workspace;
        const ready =
          made &&
          (await check("m. setup: folder added (git init yes), the agent commits in it", async (ev) => {
            await choose(folderM);
            await page.locator("[data-action=repo-init]").click({ timeout: 20_000 });
            await expect.poll(() => (mThread = findThread(folderM)), { timeout: 30_000 }).toBeTruthy();
            await send(
              page,
              [
                `A short release check. The git repo on this thread is the folder named ${basename(folderM)} (at ${checkoutOf(folderM, mThread)}).`,
                `In it, create move.txt holding exactly the line: moved by ${harness}. Then git add move.txt and commit with the message "add move". Do nothing else.`,
                "When the commit is made, reply with MOVE-SETUP-DONE and nothing else.",
              ].join("\n"),
            );
            ev.push(`reply: ${(await awaitReply(page, "MOVE-SETUP-DONE")).slice(0, 200)}`);
            const at = [checkoutOf(folderM, mThread), folderM].find((p) => existsSync(join(p, "move.txt")));
            ev.push(`move.txt in ${at}; log ${at ? gitOk(at, "log", "--oneline") : "-"}`);
            expect(at).toBeTruthy();
            await awaitIdle(page);
            beforeM = snapshot(folderM);
            ev.push(`thread ${mThread} in ${homeOf()}; folder: ${JSON.stringify(beforeM)}`);
          }));
        /** Drags thread [id]'s row onto [project]'s tile on the rail, as the operator would; what the drop zone said. */
        const drag = async (id: string): Promise<string | null> => {
          const row = page.locator(`[data-thread="${id}"]`).filter({ visible: true }).first();
          const zone = page.locator("[data-move-to]").filter({ has: page.locator(`[aria-label^="${project}"]`) }).filter({ visible: true }).first();
          const tag = page.locator("[data-move-over] [role=status]").first();
          let box = (await zone.boundingBox())!;
          let said: string | null = null;
          // Playwright picks a drag up only if the page answers its first move in time; on a page busy streaming a
          // turn it can miss it, and the press then moves as a plain mouse (hover cards open, no zone lights). A zone
          // lit for a move or a refusal says the drag is on; with none, let go back on the row (a click on it) and try again.
          for (let attempt = 0; attempt < 3; attempt++) {
            const from = (await row.boundingBox())!;
            await row.hover();
            await page.mouse.down();
            box = (await zone.boundingBox())!;
            await page.mouse.move(box.x + box.width / 2, box.y + 12, { steps: 12 });
            await page.mouse.move(box.x + box.width / 2, box.y + 16, { steps: 4 });
            said = (await tag.isVisible({ timeout: 3_000 }).catch(() => false)) ? (await tag.innerText()).trim() : null;
            if (said !== null) break;
            await shot(`m drag not picked up ${id} ${attempt + 1}`);
            missed.push(`${id}: try ${attempt + 1} was not picked up as a drag`);
            // The last try drops where it is, as before, so the check says what it saw.
            if (attempt === 2) break;
            await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2, { steps: 4 });
            await page.mouse.up();
            await page.keyboard.press("Escape");
            await page.waitForTimeout(1_000);
          }
          await shot(`m dragging ${id}`);
          // A resting pointer keeps firing dragover in a real drag; this one fires only on a move. Without a fresh one
          // just before the release, the page reads the drag as last seen outside and pops the thread into a window.
          await page.mouse.move(box.x + box.width / 2, box.y + 18, { steps: 3 });
          // Main judges a drag out of the window by the OS pointer (main.ts dragOut), which Playwright's mouse never
          // moves: it sits wherever the operator's own mouse is. Point main at the drop, as a real drag would leave it.
          await slate.app.evaluate(({ screen, BrowserWindow }, at) => {
            const win = BrowserWindow.getAllWindows().find((w) => w.isVisible()) ?? BrowserWindow.getAllWindows()[0]!;
            const c = win.getContentBounds();
            const point = { x: Math.round(c.x + at.x), y: Math.round(c.y + at.y) };
            const real = screen.getCursorScreenPoint.bind(screen);
            screen.getCursorScreenPoint = () => point;
            setTimeout(() => void (screen.getCursorScreenPoint = real), 3_000);
          }, { x: box.x + box.width / 2, y: box.y + 18 });
          await page.mouse.up();
          // A drop on a project, refused or not, must not read as a drag out of the window and pop the thread into its
          // own window. Should it, record it and put the thread back, so the checks after this one still have its chat.
          const popped = page.getByText("This thread is in its own window").filter({ visible: true }).first();
          if (await popped.isVisible({ timeout: 2_500 }).catch(() => false)) {
            await shot(`m popped out ${id}`);
            popOuts.push(`${id} popped into its own window after a drop that said: ${said ?? "(nothing)"}`);
            await page.getByRole("button", { name: "Put back", exact: true }).filter({ visible: true }).first().click();
            await expect(popped).toBeHidden({ timeout: 10_000 });
          }
          return said;
        };
        const popOuts: string[] = [];
        /** Drag tries Playwright did not pick up, retried; said in the evidence, as they are the test's, not the app's. */
        const missed: string[] = [];
        const notices = () => page.locator("[data-notice]").filter({ visible: true }).allInnerTexts();
        /** The workspace [ws]'s own file (data/workspaces/<ws>/workspace.json), where a project lists its folders. */
        const workspaceFile = (ws: string | undefined) => {
          const path = join(scratch.data, "workspaces", ws ?? "-", "workspace.json");
          return existsSync(path) ? readFileSync(path, "utf8") : "";
        };
        if (ready) {
          await check("m. mid-turn drag: refused, nothing changes", async (ev) => {
            const marker = longMarker(harness, "m");
            await send(page, longTurn(marker, "MID-DONE"));
            await expect.poll(() => (existsSync(marker) ? readFileSync(marker, "utf8") : ""), { timeout: TURN_MS }).toBe("start");
            const wsBefore = homeOf();
            const missedBefore = missed.length;
            try {
              const said = await drag(mThread!);
              ev.push(...missed.slice(missedBefore));
              await page.waitForTimeout(3_000);
              ev.push(...popOuts.slice(-1).filter((p) => p.startsWith(mThread!)));
              const shown = await notices();
              ev.push(`drop zone said: ${JSON.stringify(said)}; notices: ${JSON.stringify(shown)}; files question: ${await page.locator("[data-action=files-move]").count()}`);
              if (await page.locator("[data-action=files-move]").count()) await page.locator("[data-action=files-move]").click();
              await page.waitForTimeout(3_000);
              ev.push(`workspace before ${wsBefore}, after ${homeOf()}; command ${readFileSync(marker, "utf8")} at the drop`);
              expect(homeOf(), "the thread stays where it was").toBe(wsBefore);
              expect(snapshot(folderM)).toEqual(beforeM);
              expect(`${said ?? ""} ${shown.join(" ")}`.trim(), "the operator is told why it does not move").not.toBe("");
            } finally {
              // Whatever was seen, the long turn ends before the next check drags, or that drag meets this turn.
              await awaitReply(page, "MID-DONE");
              await awaitIdle(page);
            }
            expect(readFileSync(marker, "utf8"), "the turn ran to its end").toBe("end");
            expect(homeOf()).toBe(wsBefore);
          });
          await check(`m. drag onto a project with its Add-folder repo: ${MOVE_EXPECT}`, async (ev) => {
            const wsBefore = homeOf();
            const missedBefore = missed.length;
            const said = await drag(mThread!);
            ev.push(...missed.slice(missedBefore));
            ev.push(`drop zone said: ${JSON.stringify(said)}`);
            ev.push(...popOuts.slice(-1).filter((p) => p.startsWith(mThread!)));
            const files = page.locator("[data-action=files-move]");
            if (await files.isVisible({ timeout: 5_000 }).catch(() => false)) {
              ev.push(`files question: ${(await page.locator("[role=dialog]").last().innerText()).replace(/\s+/g, " ").slice(0, 300)}`);
              await files.click();
            }
            await page.waitForTimeout(5_000);
            ev.push(`notices: ${JSON.stringify(await notices())}`);
            const rows = threadRows(scratch.data).filter((r) => r.record.id === mThread);
            ev.push(`records of ${mThread}: ${JSON.stringify(rows.map((r) => ({ ws: r.workspace, folders: r.record.folders, worktrees: r.record.worktrees })))}`);
            const wsJson = workspaceFile(rows[0]?.workspace);
            ev.push(`${rows[0]?.workspace}/workspace.json names the folder: ${wsJson.toLowerCase().includes(realpathSync(folderM).toLowerCase())}`);
            const after = snapshot(folderM);
            ev.push(`folder after: ${JSON.stringify(after)}`);
            expect(after, "the folder untouched: files, .git, HEAD").toEqual(beforeM);
            expect(rows, "one record, no half-moved copy").toHaveLength(1);
            if (MOVE_EXPECT === "refused") {
              expect(rows[0]!.workspace, "the thread stays in Threads").toBe(wsBefore);
              expect(onThread(folderM, mThread), "its folder still on it").toBe(true);
              expect(`${said} ${(await notices()).join(" ")}`).toMatch(/repos|keeps them/i);
            } else {
              expect(rows[0]!.workspace, "the thread is in the project now").not.toBe(wsBefore);
              expect(onThread(folderM, mThread), "its folder still on it").toBe(true);
              expect(wsJson.toLowerCase(), "the project lists the folder where it is").toContain(realpathSync(folderM).toLowerCase());
            }
          });
          await check("m. a drop onto a project never pops the thread into its own window", async (ev) => {
            ev.push(popOuts.length ? popOuts.join("; ") : "no drop popped the thread out");
            expect(popOuts, "a refused or accepted drop is not a drag out of the window").toEqual([]);
          });
          await check("m. after the drag, the thread takes a real turn in its folder", async (ev) => {
            const row = page.locator(`[data-thread="${mThread}"]`).filter({ visible: true }).first();
            if (await row.isVisible().catch(() => false)) await row.click();
            await send(
              page,
              `A short release check. In the repo ${basename(folderM)} (at ${checkoutOf(folderM, mThread)}), create after.txt holding the line: after the move. git add and commit it with the message "after move". Then reply with AFTER-MOVE-DONE and nothing else.`,
            );
            ev.push(`reply: ${(await awaitReply(page, "AFTER-MOVE-DONE")).slice(0, 200)}`);
            const at = [checkoutOf(folderM, mThread), folderM].find((p) => existsSync(join(p, "after.txt")));
            ev.push(`after.txt in ${at}; log ${at ? gitOk(at, "log", "--oneline", "-3") : "-"}`);
            expect(at).toBeTruthy();
            expect(gitOk(at!, "log", "--format=%s", "-1")).toBe("after move");
          });
        }
        if (made)
          await check("m. control: a project-less thread with only scratch files gets the files question and moves", async (ev) => {
            await page.locator("[data-action=rail-threads]").click();
            await page.locator("[data-action=threads-section-new], [data-action=threads-section-empty]").filter({ visible: true }).first().click();
            await expect(addFolder).toBeVisible({ timeout: 30_000 });
            await pickHarness();
            await expect(addFolder).toBeVisible({ timeout: 30_000 });
            await send(page, "A short release check. In your current working directory, create the file scratch-note.txt holding the line: scratch only. Do not use git. Then reply with SCRATCH-DONE and nothing else.");
            ev.push(`reply: ${(await awaitReply(page, "SCRATCH-DONE")).slice(0, 200)}`);
            await awaitIdle(page);
            const scratchHome = join(scratch.root, "scratch");
            const control = threadRows(scratch.data).find((r) => r.record.id !== mThread && r.record.id !== threadId && existsSync(join(scratchHome, String(r.record.id), "scratch-note.txt")));
            ev.push(`control thread: ${control?.record.id} in ${control?.workspace}`);
            expect(control, "the note is in a thread's own scratch folder").toBeTruthy();
            // ownFiles is worked out when the engine lists the threads, so a note written just now can read as nothing
            // made until the next listing: drag again a few times, and record how long the flag lagged the file.
            const madeAt = Date.now();
            let said = await drag(String(control!.record.id));
            for (let i = 0; i < 4 && /not made anything/i.test(said ?? ""); i++) {
              ev.push(`drop zone said ${JSON.stringify(said)} ${Math.round((Date.now() - madeAt) / 1000)} s after the note was made; dragging again`);
              await page.waitForTimeout(8_000);
              said = await drag(String(control!.record.id));
            }
            ev.push(`drop zone said: ${JSON.stringify(said)}`);
            const files = page.locator("[data-action=files-move]");
            await expect(files, "the files question").toBeVisible({ timeout: 15_000 });
            ev.push(`files question: ${(await page.locator("[role=dialog]").last().innerText()).replace(/\s+/g, " ").slice(0, 300)}`);
            await files.click();
            await page.waitForTimeout(5_000);
            ev.push(`notices: ${JSON.stringify(await notices())}`);
            const now = threadRows(scratch.data).filter((r) => r.record.id === control!.record.id);
            ev.push(`now: ${JSON.stringify(now.map((r) => ({ ws: r.workspace, folders: r.record.folders })))}`);
            expect(now).toHaveLength(1);
            expect(now[0]!.workspace, "moved into the project").not.toBe(control!.workspace);
          });
      }
      await check("turns right after a repo went on or off: each reaches the agent within 2 minutes", async (ev) => {
        const timed = repoTurnLatency(scratch.data);
        for (const t of timed) ev.push(`${t.toLog ?? "never"} s to the chat log, ${t.toAgent ?? "never"} s to the agent's first output (${t.file ?? "-"}): ${t.text}`);
        const slow = timed.filter((t) => t.toAgent === null || t.toAgent > 120);
        expect(slow.map((t) => t.text), "sends that sat queued or never reached the agent").toEqual([]);
      });
    } finally {
      save();
      spa.server.close();
      await info.attach(`${harness} release edge checks`, { path: file, contentType: "application/json" }).catch(() => undefined);
      await slate.quit(info).catch(() => undefined);
      slate.stopEngine();
      rmSync(homeBase, { recursive: true, force: true });
    }
    const failed = report.checks.filter((c) => !c.ok);
    expect(failed.map((c) => `${c.name}: ${c.error}`), `${harness}: failed edge checks`).toEqual([]);
  });
}

// ------------------------------------------------------------------ l. Issues, once

/**
 * A data folder as 0.1.3 left it: settings, the Issues plugin it shipped (v0.1.3-stable's bundled-plugins/issues,
 * enabled by default then) unpacked into plugins/, and state.json as its store wrote it, with [off] the
 * operator's switch. [version] overrides the unpacked manifest's version, to make this build's seed upgrade it.
 */
function seed013(data: string, off: boolean, version?: string): string {
  const target = join(data, "plugins", "issues");
  mkdirSync(target, { recursive: true });
  const repo = resolve(import.meta.dirname, "..", "..", "..");
  const tar = execFileSync("git", ["archive", "--format=tar", "v0.1.3-stable", "client/bundled-plugins/issues"], { cwd: repo, maxBuffer: 64 << 20 });
  execFileSync("tar", ["-x", "--strip-components=3", "-C", target], { input: tar });
  const manifestPath = join(target, "plugin.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { version: string };
  if (version) writeFileSync(manifestPath, JSON.stringify({ ...manifest, version }, null, 2));
  const seeded = version ?? manifest.version;
  writeFileSync(
    join(data, "plugins", "state.json"),
    JSON.stringify({ disabled: off ? ["issues"] : [], installedAt: { issues: new Date(Date.now() - 86_400_000).toISOString() }, sources: {}, seeded: { issues: seeded } }, null, 2),
  );
  return seeded;
}

test("release 0.1.4 edges: Issues upgrade from a 0.1.3 profile", async ({}, info) => {
  test.skip(!GROUPS.has("issues"), "issues group not picked");
  const report: Report = { harness: "issues-upgrade", checks: [] };
  const dir = join(out, "release-edges", "issues-upgrade");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const file = join(out, "release-edges", "issues-upgrade.json");
  const save = () => writeFileSync(file, JSON.stringify(report, null, 2));
  const cases: { name: string; off: boolean; version?: string }[] = [
    { name: "l. 0.1.3 profile with Issues ON (1.6.0 as shipped) stays ON", off: false },
    { name: "l. 0.1.3 profile with Issues ON at an older 1.5.0 (upgraded on launch) stays ON", off: false, version: "1.5.0" },
    { name: "l. 0.1.3 profile with Issues OFF stays OFF", off: true },
  ];
  for (const c of cases) {
    const ch: Check = { name: c.name, ok: false, evidence: [] };
    report.checks.push(ch);
    const scratch = makeScratch();
    const slate = new Slate(scratch);
    try {
      const seeded = seed013(scratch.data, c.off, c.version);
      ch.evidence.push(`seeded ${scratch.data}/plugins: issues ${seeded}, disabled=${c.off ? '["issues"]' : "[]"}`);
      await slate.launch();
      const { page } = slate;
      await pastFirstRun(page);
      await expect(page.locator("[data-action=repo-add-folder]").filter({ visible: true })).toBeVisible({ timeout: 60_000 });
      const state = JSON.parse(readFileSync(join(scratch.data, "plugins", "state.json"), "utf8")) as { disabled?: string[]; seeded?: Record<string, string> };
      const manifest = JSON.parse(readFileSync(join(scratch.data, "plugins", "issues", "plugin.json"), "utf8")) as { version: string; enabledByDefault?: boolean };
      ch.evidence.push(`after launch: state.json disabled=${JSON.stringify(state.disabled)} seeded.issues=${state.seeded?.issues}; installed ${manifest.version} enabledByDefault=${manifest.enabledByDefault}`);
      const row = page.locator("[data-action=page-issues-issues]");
      await page.waitForTimeout(3_000);
      ch.evidence.push(`sidebar Issues rows: ${await row.count()}`);
      await openSettings(slate);
      await page.locator("[data-category=plugins]").click();
      const toggle = page.locator("[data-plugin=issues] [data-setting='plugin.installed.issues']");
      await expect(toggle).toBeVisible();
      const checked = await toggle.getAttribute("aria-checked");
      ch.evidence.push(`Settings > Plugins > Issues aria-checked=${checked}`);
      const path = join(dir, `${report.checks.length}-${c.off ? "off" : "on"}${c.version ? `-${c.version}` : ""}.png`);
      await page.screenshot({ path }).catch(() => undefined);
      ch.shot = path;
      expect(state.disabled?.includes("issues") ?? false, "state.json's off switch").toBe(c.off);
      expect(checked).toBe(c.off ? "false" : "true");
      ch.ok = true;
    } catch (e) {
      ch.error = (e instanceof Error ? e.message : String(e)).slice(0, 2_000);
    } finally {
      console.log(`issues · ${c.name}: ${ch.ok ? "pass" : `FAIL: ${ch.error?.split("\n")[0]}`}`);
      save();
      await slate.quit(info).catch(() => undefined);
      slate.stopEngine();
    }
  }
  await info.attach("issues upgrade checks", { path: file, contentType: "application/json" }).catch(() => undefined);
  expect(report.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.error}`)).toEqual([]);
});
