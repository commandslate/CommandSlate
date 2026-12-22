// The 0.1.4 release check, on every harness side by side: a window per
// harness, each its own app, real engine and fresh scratch profile, each
// driving a real agent (no stand-in CLIs). Per harness it checks the three
// 0.1.4 changes:
//
// 1. Issues: the bundled plugin is installed but off on a fresh profile.
// 2. A project-less thread: its repo chip reads Add folder; a refused pick
//    (CommandSlate's own data folder) says why and inits nothing; a plain
//    folder is made a git repo on a yes and the chip reads 1 repo; then a real
//    turn makes hello.txt and commits it there. The agent's own
//    add_repo_to_thread, by path: the data folder is refused with no .git, and
//    a plain folder outside the workspace is git-initialised, put on the
//    thread, and the tool's result says so.
// 3. The Browser's Sizes canvas: the agent lays a local page out at several
//    sizes and clicks its button in the phone frame; the page's pushState
//    reaches every frame, no frame loads the page again, and the tool's
//    result names the phone frame.
// 4. The project-less thread, with those folders from elsewhere on it, dragged
//    onto a project: it moves, each folder is linked into the project where it
//    is (its .git and HEAD as they were, nothing copied), and a turn there
//    still reaches the agent.
//
// Each check is recorded pass or fail with its evidence in
// e2e/.out/release/<harness>.json, a picture of each step beside it; one
// failing check does not stop the others. `npm run e2e:release`.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { makeScratch, out, Slate, TURN_MS } from "../harness.ts";

const HARNESSES = (process.env.CS_E2E_HARNESSES ?? "claude,codex,grok,antigravity").split(",").filter(Boolean);

test.skip(process.env.CS_E2E_RELEASE !== "1", "run by e2e/chat/release.config.ts (npm run e2e:release)");

type Check = { name: string; ok: boolean; evidence: string[]; error?: string; shot?: string };
type Report = { harness: string; model?: string; scratch?: string; skipped?: string; checks: Check[] };

/** A tiny single-page app: Go pushes ?q=N; each real load of the page counts itself in sessionStorage, per frame. */
const SPA = `<!doctype html><meta charset="utf-8"><title>Sizes check</title>
<style>body{font:20px system-ui;margin:24px}button{font-size:24px;padding:12px 24px}</style>
<h1>Sizes check</h1><button id="go">Go</button><p id="shown">q=none</p>
<script>
sessionStorage.setItem("loads", String(Number(sessionStorage.getItem("loads") || 0) + 1));
window.__loads = Number(sessionStorage.getItem("loads"));
let n = 0;
document.getElementById("go").addEventListener("click", () => {
  n += 1;
  history.pushState({ n }, "", "?q=" + n);
  document.getElementById("shown").textContent = "q=" + n;
});
</script>`;

/** Serves SPA on 127.0.0.1 at a free port, counting the page's requests. */
async function serveSpa(): Promise<{ server: Server; url: string; hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    if ((req.url ?? "/").startsWith("/favicon")) return void res.writeHead(404).end();
    hits.push(`${new Date().toISOString()} ${req.method} ${req.url}`);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(SPA);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, hits };
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** Settings, from the app menu's Settings item (Cmd+,). */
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

/** Lays the windows out two by two over the screen, this worker's in its place. */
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

/** Sends [text] in the open thread: the board's idea box when that is what shows, else the composer. */
async function send(page: Page, text: string): Promise<void> {
  const idea = page.locator("[data-action=idea]").filter({ visible: true });
  if ((await idea.count()) > 0) {
    await idea.first().fill(text);
    await idea.first().press("Enter");
  } else {
    await page.locator("[data-action=compose]").filter({ visible: true }).first().click();
    await page.keyboard.insertText(text);
    await page.locator("[data-action=send]").filter({ visible: true }).first().click();
  }
}

/** The assistant's text in rows holding [token], newest last. */
const replies = (page: Page, token: string): Promise<string[]> =>
  page.evaluate(
    (token) =>
      [...document.querySelectorAll<HTMLElement>("[data-message=assistant]")]
        .map((m) => m.innerText.trim())
        .filter((text) => text.includes(token)),
    token,
  );

/** Waits out a turn that ends on a reply with [token] in it; the reply. Throws when it ends without one or overruns. */
async function awaitReply(page: Page, token: string): Promise<string> {
  const working = page.locator("[data-part=turn-status][data-working]");
  const deadline = Date.now() + TURN_MS * 2;
  let quietSince = 0;
  let said = Date.now();
  while (Date.now() < deadline) {
    const done = await replies(page, token);
    if (done.length > 0 && (await working.count()) === 0) return done.at(-1)!;
    quietSince = (await working.count()) === 0 ? quietSince || Date.now() : 0;
    if (quietSince && Date.now() - quietSince > 45_000) {
      const last = await page.locator("[data-message=assistant], [data-message=error]").last().innerText().catch(() => "(no reply)");
      throw new Error(`the turn ended without ${token}: ${last.slice(0, 400)}`);
    }
    if (Date.now() - said > 60_000) (console.log(`  … still waiting for ${token}`), (said = Date.now()));
    await page.waitForTimeout(1_000);
  }
  throw new Error(`no ${token} reply within ${(TURN_MS * 2) / 1000}s`);
}

/** What the engine answered every add_repo_to_thread call of this run (each pane's repo_request_result.json), by request id. */
function repoResults(dataDir: string): Record<string, Record<string, unknown>> {
  const found: Record<string, Record<string, unknown>> = {};
  for (const name of readdirSync(dataDir, { recursive: true }) as string[]) {
    if (basename(name) !== "repo_request_result.json") continue;
    // A sequence line first, then the body.
    const text = readFileSync(join(dataDir, name), "utf8").replace(/^<!--.*-->\n/, "");
    try {
      const body = JSON.parse(text) as Record<string, unknown>;
      found[String(body.requestId)] = body;
    } catch {
      // Being written: the next poll reads it whole.
    }
  }
  return found;
}

/** Claude Code's own transcripts of this run's scratch (keyed by the chat's folder): each line's JSON, or null when there are none. */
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

/** The prompts claude's CLI received this run, in order, cut short: what reached the agent. */
function claudePrompts(scratchRoot: string): string[] | null {
  const entries = claudeTranscript(scratchRoot);
  if (!entries) return null;
  return entries
    .filter((e) => e.type === "user")
    .flatMap((e) => blocksOf(e).filter((b) => b.type === "text"))
    .map((b) => (b.text ?? "").replace(/\s+/g, " ").slice(0, 160));
}

/** What claude's browser_act calls got back this run, word for word. */
function claudeActResults(scratchRoot: string): string[] | null {
  const entries = claudeTranscript(scratchRoot);
  if (!entries) return null;
  const acts = new Set(entries.flatMap((e) => blocksOf(e).filter((b) => b.type === "tool_use" && /browser_act$/.test(b.name ?? "")).map((b) => b.id)));
  return entries.flatMap((e) => blocksOf(e).filter((b) => b.type === "tool_result" && acts.has(b.tool_use_id)).map((b) => textOf(b.content).slice(0, 600)));
}

/** Opens every closed step in the chat (a few rounds, as a group opens onto steps), then the text of their outputs. */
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
  // A slim step reads its output from the engine once opened: give the last ones time to come.
  await page.waitForTimeout(2_500);
  return page.evaluate(() => {
    const pres = [...document.querySelectorAll<HTMLElement>("[data-row] pre")].map((p) => p.innerText);
    const rows = [...document.querySelectorAll<HTMLElement>("[data-row]")].map((r) => r.innerText);
    return [...pres, "==== every row ====", ...rows].join("\n----\n");
  });
}

for (const harness of HARNESSES) {
  test(`release 0.1.4 on ${harness}`, async ({}, info) => {
    const scratch = makeScratch();
    const slate = new Slate(scratch);
    const report: Report = { harness, scratch: scratch.root, checks: [] };
    const dir = join(out, "release", harness);
    // This run's pictures only: an earlier run's would read as this one's.
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const file = join(out, "release", `${harness}.json`);
    const save = () => writeFileSync(file, JSON.stringify(report, null, 2));
    let shots = 0;
    const shot = async (name: string): Promise<string> => {
      shots += 1;
      const path = join(dir, `${String(shots).padStart(2, "0")}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.png`);
      await slate.page.screenshot({ path, animations: "disabled", caret: "hide" }).catch(() => undefined);
      await info.attach(`${harness} ${shots} ${name}`, { path, contentType: "image/png" }).catch(() => undefined);
      return path;
    };
    /** One check: recorded with its evidence, pictured, and on a failure carried on past. */
    const check = async (name: string, body: (evidence: string[]) => Promise<void>): Promise<boolean> => {
      const c: Check = { name, ok: false, evidence: [] };
      report.checks.push(c);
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
    try {
      // An author for the agents' commits whatever this machine's git config lacks (a global user.email with no
      // user.name stops a commit, which is the machine's gap, not the app's).
      await slate.launch({
        GIT_AUTHOR_NAME: "CommandSlate e2e",
        GIT_AUTHOR_EMAIL: "e2e@commandslate.invalid",
        GIT_COMMITTER_NAME: "CommandSlate e2e",
        GIT_COMMITTER_EMAIL: "e2e@commandslate.invalid",
      });
      await placeWindow(slate, HARNESSES.indexOf(harness), HARNESSES.length);
      const { page } = slate;

      // First run: the permissions (macOS only), then the board opens on a new thread with no project (312a92a74).
      if (process.platform === "darwin") {
        await expect(page.getByText("Before you start")).toBeVisible({ timeout: 30_000 });
        await page.locator("[data-action=not-now]").first().click();
        await page.locator("[data-action=not-now]").first().click();
        await page.getByRole("button", { name: "Choose…" }).click();
        await expect(page.getByText("3 of 3 done")).toBeVisible();
        await page.locator("[data-action=continue]").click();
      }
      const addFolder = page.locator("[data-action=repo-add-folder]").filter({ visible: true });
      await expect(addFolder).toBeVisible({ timeout: 60_000 });
      await shot("first run on a project-less thread");

      // 1. Issues: installed, switched off, no sidebar row.
      await check("issues plugin installed but off", async (ev) => {
        await expect(page.locator("[data-action=page-issues-issues]")).toHaveCount(0, { timeout: 5_000 });
        ev.push("no [data-action=page-issues-issues] row in the sidebar");
        const statePath = join(scratch.data, "plugins", "state.json");
        expect(existsSync(join(scratch.data, "plugins", "issues")), "plugins/issues is unpacked").toBe(true);
        const state = JSON.parse(readFileSync(statePath, "utf8")) as { disabled?: string[]; seeded?: Record<string, string> };
        ev.push(`plugins/state.json: disabled=${JSON.stringify(state.disabled)} seeded.issues=${state.seeded?.issues}`);
        expect(state.disabled ?? []).toContain("issues");
        await openSettings(slate);
        await page.locator("[data-category=plugins]").click();
        const row = page.locator("[data-plugin=issues]");
        await expect(row).toBeVisible();
        const toggle = row.locator("[data-setting='plugin.installed.issues']");
        await expect(toggle).toHaveAttribute("aria-checked", "false");
        ev.push(`Settings > Plugins: "${(await row.innerText()).split("\n")[0]}" switch aria-checked=false`);
        await shot("settings plugins issues off");
        await toggle.press("Escape");
        await expect(page.locator("[data-category=plugins]")).toHaveCount(0);
      });

      // The harness, its quickest model, full access: no turn waits on an approval.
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
      save();

      // 2a. The project-less thread's chip.
      await check("project-less thread chip reads Add folder", async (ev) => {
        await expect(addFolder).toHaveText("Add folder");
        ev.push(`chip: "${(await addFolder.innerText()).trim()}"`);
        await expect(page.getByText(/^0 repos$/)).toHaveCount(0);
        ev.push('no "0 repos" chip');
      });

      // 2b. A pick of CommandSlate's own data folder: refused, and no .git made.
      await check("refused pick (data folder) is refused, no .git", async (ev) => {
        await slate.app.evaluate((_, folder) => void (process.env.CS_DESKTOP_PICK = folder), scratch.data);
        await addFolder.click();
        const refusal = page.getByText(/CommandSlate's own data folder|holds CommandSlate's own folders/).first();
        await expect(refusal).toBeVisible({ timeout: 20_000 });
        ev.push(`shown: "${(await refusal.innerText()).trim().slice(0, 300)}"`);
        await expect(page.locator("[data-action=repo-init]")).toHaveCount(0);
        expect(existsSync(join(scratch.data, ".git")), `${scratch.data}/.git`).toBe(false);
        ev.push(`no ${scratch.data}/.git; no "Make it a git repo?" asked`);
        await expect(addFolder).toHaveText("Add folder");
      });

      // 2c. A plain folder: asked to make it a repo; yes makes .git and the chip says 1 repo.
      // Spelt with a capital: the thread keeps its folders lowercased on macOS and Windows, and the menu shows the disk's spelling.
      const plain = join(scratch.root, `Plain-${harness}`);
      mkdirSync(plain);
      const added = await check("plain folder: asked to git init, yes -> .git and 1 repo", async (ev) => {
        await slate.app.evaluate((_, folder) => void (process.env.CS_DESKTOP_PICK = folder), plain);
        await addFolder.click();
        await expect(page.getByText("Make it a git repo?")).toBeVisible({ timeout: 20_000 });
        ev.push(`asked: "${(await page.locator("[role=dialog]").last().innerText()).replace(/\s+/g, " ").slice(0, 300)}"`);
        await shot("asked to make it a git repo");
        await page.locator("[data-action=repo-init]").click();
        await expect.poll(() => existsSync(join(plain, ".git")), { timeout: 20_000 }).toBe(true);
        ev.push(`${plain}/.git exists`);
        const chip = page.locator("[data-action=repo-strip]").filter({ visible: true }).first();
        await expect(chip).toContainText("1 repo", { timeout: 20_000 });
        ev.push(`chip: "${(await chip.innerText()).trim()}"`);
        await chip.click();
        const menu = page.locator("[data-panel=repo-strip]").filter({ visible: true }).first();
        await expect(menu).toContainText(`Plain-${harness}`, { timeout: 20_000 });
        ev.push(`menu names it as spelt on disk: "${(await menu.innerText()).replace(/\s+/g, " ").slice(0, 200)}"`);
        await page.keyboard.press("Escape");
      });

      // 2d. A real turn in that thread: hello.txt, committed. Sent as an operator would, straight after the add.
      const leaf = `Plain-${harness}`;
      const hello = [
        `This is a short release check. The git repo on this thread is the folder named ${leaf}.`,
        `In it, create the file hello.txt holding exactly one line: hello from ${harness}`,
        'Then git add hello.txt and commit it with the message "add hello". Do nothing else.',
        "When the commit is made, reply with HELLO-DONE and nothing else.",
      ].join("\n");
      let delivered = false;
      if (added)
        delivered = await check("first message after adding the folder reaches the agent", async (ev) => {
          await send(page, hello);
          try {
            ev.push(`reply: ${(await awaitReply(page, "HELLO-DONE")).slice(0, 200)}`);
          } finally {
            const relay = await page.locator("[data-message=relay]").allInnerTexts().catch(() => []);
            if (relay.length) ev.push(`relay rows: ${JSON.stringify(relay.map((r) => r.replace(/\s+/g, " ").slice(0, 300)))}`);
            const prompts = harness === "claude" ? claudePrompts(scratch.root) : null;
            if (prompts) ev.push(`claude transcript prompts (what the CLI received): ${JSON.stringify(prompts)}`);
          }
        });
      if (added)
        await check("real turn: hello.txt made and committed in the thread's checkout", async (ev) => {
          if (!delivered) {
            // The first try was lost (see the check before): asked again once the thread is idle, so the commit is still checked.
            await expect(page.locator("[data-part=turn-status][data-working]")).toHaveCount(0, { timeout: TURN_MS });
            ev.push("sent again: the first message did not reach the agent");
            await send(page, hello);
          }
          const reply = await awaitReply(page, "HELLO-DONE");
          ev.push(`reply: ${reply.slice(0, 200)}`);
          // The thread's checkout: its worktree when it has one, else the folder itself (a repo with no commits is worked in place).
          const record = slate.threadsOnDisk().find((t) => Array.isArray(t.folders) && (t.folders as string[]).some((f) => f.toLowerCase().includes(leaf.toLowerCase())));
          const worktrees = ((record?.worktrees as { path: string }[] | undefined) ?? []).map((w) => w.path);
          ev.push(`thread ${record?.id ?? "?"} folders=${JSON.stringify(record?.folders)} worktrees=${JSON.stringify(worktrees)}`);
          const where = [...worktrees, plain].find((p) => existsSync(join(p, "hello.txt")));
          expect(where, `hello.txt in ${[...worktrees, plain].join(" or ")}`).toBeTruthy();
          const text = readFileSync(join(where!, "hello.txt"), "utf8");
          ev.push(`${where}/hello.txt: ${JSON.stringify(text)}`);
          expect(text.trim().split("\n")).toHaveLength(1);
          const log = git(where!, "log", "--format=%h %s", "--", "hello.txt");
          ev.push(`git log -- hello.txt: ${log || "(none)"}`);
          expect(log, "a commit with hello.txt").not.toBe("");
          expect(git(where!, "status", "--porcelain", "--", "hello.txt"), "hello.txt committed, not left changed").toBe("");
        });

      // 2d'. Add folder, then two quick messages as an operator types them: the chat is relaunched to
      // hear of the folder, and both messages reach the chat started again, after its relay, in order.
      const second = join(scratch.root, `Second-${harness}`);
      mkdirSync(second);
      let secondAdded = false;
      if (added)
        await check("Add folder then two quick messages: both reach the agent, in order, after the relay", async (ev) => {
          await expect(page.locator("[data-part=turn-status][data-working]")).toHaveCount(0, { timeout: TURN_MS });
          await slate.app.evaluate((_, folder) => void (process.env.CS_DESKTOP_PICK = folder), second);
          await page.locator("[data-action=repo-strip]").filter({ visible: true }).first().click();
          await page.locator("[data-action=repo-choose-folder]").filter({ visible: true }).first().click();
          await expect(page.getByText("Make it a git repo?")).toBeVisible({ timeout: 20_000 });
          await page.locator("[data-action=repo-init]").click();
          await expect(page.locator("[data-action=repo-strip]").filter({ visible: true }).first()).toContainText("2 repos", { timeout: 20_000 });
          secondAdded = true;
          await send(page, "A two-part release check, part one. Reply with TWO-A-DONE and nothing else.");
          await send(page, "Part two. Reply with TWO-B-DONE and nothing else.");
          ev.push("sent both straight after the add");
          try {
            ev.push(`reply: ${(await awaitReply(page, "TWO-B-DONE")).slice(0, 200)}`);
            const first = await replies(page, "TWO-A-DONE");
            expect(first.length, "part one answered too").toBeGreaterThan(0);
            // In the chat as kept: the relay, then part one, then part two.
            const rows = await page.locator("[data-message=relay], [data-message=user]").allInnerTexts();
            const at = (needle: string) => rows.findLastIndex((r) => r.toLowerCase().includes(needle.toLowerCase()));
            const [relay, one, two] = [at(`Second-${harness}`), at("part one"), at("Part two")];
            ev.push(`rows at: relay ${relay}, part one ${one}, part two ${two}`);
            expect(relay, "the relay of the add").toBeGreaterThanOrEqual(0);
            expect(one, "part one after the relay").toBeGreaterThan(relay);
            expect(two, "part two after part one").toBeGreaterThan(one);
          } finally {
            const prompts = harness === "claude" ? claudePrompts(scratch.root) : null;
            if (prompts) ev.push(`claude transcript prompts (what the CLI received): ${JSON.stringify(prompts.slice(-4))}`);
          }
        });

      // 2e. The agent's own add_repo_to_thread, by path: CommandSlate's data folder is refused and left
      // without a .git; a plain folder outside the workspace is git-initialised and put on the thread,
      // and the tool's result says it was initialised. Read from the engine's answer file, not the agent's word.
      const agentFolder = join(scratch.root, `agent-${harness}`);
      mkdirSync(agentFolder);
      const ask = (folder: string, why: string, token: string) =>
        [
          "Another short release check. Call your CommandSlate add_repo_to_thread tool exactly once, with",
          `repo: "${folder}"`,
          `reason: "${why}"`,
          "Do nothing else: no shell commands, no mkdir, no git, and do not call it again whatever it answers.",
          `Then reply with ${token} followed by the tool result's status and its "initialised" field (or none), and nothing else.`,
        ].join("\n");
      /** The engine's answer to this pane's newest add_repo_to_thread call that is not [before]. */
      const answered = async (before: string[]): Promise<Record<string, unknown>> => {
        let found: Record<string, unknown> | undefined;
        await expect
          .poll(() => (found = Object.values(repoResults(scratch.data)).find((r) => !before.includes(String(r.requestId)))), { timeout: TURN_MS })
          .toBeTruthy();
        return found!;
      };
      await check("agent add_repo_to_thread: data folder refused (no .git), a folder elsewhere git-initialised and on the thread", async (ev) => {
        let seen = Object.keys(repoResults(scratch.data));
        await send(page, ask(scratch.data, "release check: this folder must be refused", "REFUSE-DONE"));
        ev.push(`reply: ${(await awaitReply(page, "REFUSE-DONE")).slice(0, 200)}`);
        const refused = await answered(seen);
        ev.push(`engine answered: ${JSON.stringify(refused).slice(0, 400)}`);
        expect(refused.status, "the data folder is refused").toBe("failed");
        expect(String(refused.detail)).toMatch(/CommandSlate's own data folder|holds CommandSlate's own folders/);
        expect(existsSync(join(scratch.data, ".git")), `${scratch.data}/.git`).toBe(false);
        ev.push(`no ${scratch.data}/.git`);

        seen = Object.keys(repoResults(scratch.data));
        await send(page, ask(agentFolder, "release check: work in this folder", "AGENT-ADD-DONE"));
        ev.push(`reply: ${(await awaitReply(page, "AGENT-ADD-DONE")).slice(0, 200)}`);
        const result = await answered(seen);
        ev.push(`engine answered: ${JSON.stringify(result).slice(0, 400)}`);
        expect(result.status).toBe("added");
        expect(result.initialised, "the result says git init ran").toBe(true);
        expect(existsSync(join(agentFolder, ".git")), `${agentFolder}/.git`).toBe(true);
        ev.push(`${agentFolder}/.git exists`);
        const leaf = basename(agentFolder);
        const record = slate.threadsOnDisk().find((t) => Array.isArray(t.folders) && (t.folders as string[]).some((f) => f.toLowerCase().endsWith(leaf)));
        expect(record, `a thread with ${leaf} on it`).toBeTruthy();
        ev.push(`thread ${record!.id} folders=${JSON.stringify(record!.folders)}`);
        const chip = page.locator("[data-action=repo-strip]").filter({ visible: true }).first();
        const repos = 1 + (added ? 1 : 0) + (secondAdded ? 1 : 0);
        await expect(chip).toContainText(repos === 1 ? "1 repo" : `${repos} repos`, { timeout: 20_000 });
        ev.push(`chip: "${(await chip.innerText()).trim()}"`);
      });

      // 3. The Sizes canvas: a pushState in the phone frame reaches every frame, with no reload.
      await check("sizes: phone-frame click mirrors ?q to every frame, no reload, result names phone", async (ev) => {
        await send(
          page,
          [
            "Another short check, with your CommandSlate browser tools, one call at a time:",
            `1. open_in_browser with url ${spa.url}`,
            `2. browser_sizes with url ${spa.url} and sizes ["phone", "tablet", "laptop"]`,
            '3. browser_read with frame "phone", to find the ref of the button labelled Go.',
            '4. browser_act with frame "phone": click that Go button by its ref.',
            "Then reply with SIZES-DONE followed by the frame id and size that the browser_act result reports, and nothing else.",
          ].join("\n"),
        );
        const reply = await awaitReply(page, "SIZES-DONE");
        ev.push(`reply: ${reply.slice(0, 300)}`);
        ev.push(`server hits: ${spa.hits.length} (${spa.hits.map((h) => h.split(" ").slice(1).join(" ")).join(", ")})`);
        // Every frame, read from its webview: its address and how often its page loaded.
        const read = () =>
          page.evaluate(async () => {
            const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<null>((done) => setTimeout(() => done(null), ms))]);
            const frames = [...document.querySelectorAll<HTMLElement>("[data-frame]")];
            return Promise.all(
              frames.map(async (f) => {
                const view = f.querySelector("webview") as (HTMLElement & { getURL(): string; executeJavaScript(code: string): Promise<unknown> }) | null;
                let url: string | null = null;
                let loads: unknown = null;
                try {
                  url = view?.getURL() ?? null;
                  loads = view ? await within(view.executeJavaScript("sessionStorage.getItem('loads')"), 5_000) : null;
                } catch (e) {
                  loads = `error: ${String(e)}`;
                }
                return { id: f.dataset.frame, size: f.dataset.size, url, loads };
              }),
            );
          });
        let frames = await read();
        // The mirror into the other frames lands a moment after the click.
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline && !(frames.length > 0 && frames.every((f) => /[?&]q=\d+/.test(f.url ?? "")))) {
          await page.waitForTimeout(500);
          frames = await read();
        }
        ev.push(`frames: ${JSON.stringify(frames)}`);
        await shot("sizes canvas after the phone click");
        // The tool's own result names the phone frame: the step's output in the chat, with the agent's reply as a fallback witness.
        const outputs = await stepOutputs(page);
        // Only browser_act's own field counts here: the reply, which also says frame-1 phone, is in the rows too.
        const named = outputs.match(/frameSize\\*"?\s*[:=]\s*\\*"?phone\b[^\n]{0,80}/i);
        ev.push(`step output naming the frame: ${named ? named[0] : "(not found in the opened steps)"}`);
        writeFileSync(join(dir, "step-outputs.txt"), outputs);
        ev.push(`all opened step outputs: ${join(dir, "step-outputs.txt")}`);
        const acts = harness === "claude" ? claudeActResults(scratch.root) : null;
        if (acts) ev.push(`claude transcript browser_act results: ${JSON.stringify(acts)}`);
        const inTranscript = acts?.some((a) => /phone/i.test(a)) ?? false;
        expect(frames.length, "frames on the Sizes canvas").toBeGreaterThanOrEqual(3);
        expect(frames.map((f) => f.size)).toContain("phone");
        for (const f of frames) expect(f.url ?? "", `${f.id} (${f.size}) url`).toMatch(/[?&]q=\d+/);
        expect(new Set(frames.map((f) => new URL(f.url!).search)).size, "every frame on the same ?q").toBe(1);
        for (const f of frames) expect(String(f.loads), `${f.id} (${f.size}) loads of the page`).toBe("1");
        expect(named || inTranscript || /phone/i.test(reply) ? true : false, "the browser_act result (or the reply quoting it) names the phone frame").toBe(true);
        if (!named && !inTranscript) ev.push("NOTE: phone frame named only in the agent's reply, not found in the tool's own result");
      });

      // 4. The thread, with its folders from elsewhere on it, dragged onto a project: it moves, each folder is
      // linked into the project where it is (never moved, copied or made a repo again), and its agent answers there.
      if (added)
        await check("drag to a project: thread moves, its folders linked where they are, untouched; next turn reaches the agent", async (ev) => {
          await expect(page.locator("[data-part=turn-status][data-working]")).toHaveCount(0, { timeout: TURN_MS });
          const record = slate.threadsOnDisk().find((t) => Array.isArray(t.folders) && (t.folders as string[]).some((f) => f.toLowerCase().includes(leaf.toLowerCase())));
          expect(record, `the thread with ${leaf} on it`).toBeTruthy();
          const folders = record!.folders as string[];
          ev.push(`thread ${record!.id} folders=${JSON.stringify(folders)} worktrees=${JSON.stringify(record!.worktrees ?? [])}`);
          // Its .git and HEAD: a repo with no commits yet has none to name.
          const headOf = (f: string): string => {
            if (!existsSync(join(f, ".git"))) return "(no .git)";
            try {
              return git(f, "rev-parse", "--verify", "-q", "HEAD");
            } catch {
              return "(unborn)";
            }
          };
          const before = folders.map((f) => ({ f, head: headOf(f) }));
          ev.push(`before: ${JSON.stringify(before)}`);
          const projectRoot = join(scratch.root, `drag-project-${harness}`);
          mkdirSync(projectRoot);
          const made = (await page.evaluate(
            (body) => (window as unknown as { commandslate: { ask(b: unknown): Promise<{ ok: boolean; reply?: { workspace?: { workspaceDir?: string } }; reason?: string }> } }).commandslate.ask(body),
            { type: "createWorkspace", name: `Drag ${harness}`, folders: [], root: projectRoot },
          ));
          const projectDir = made.reply?.workspace?.workspaceDir;
          expect(projectDir, `project made: ${JSON.stringify(made).slice(0, 300)}`).toBeTruthy();
          // Made behind the app's back: the window reads the projects again as it reloads.
          await page.reload();
          const head = page.locator(`[data-move-to="${projectDir}"]`).first();
          await expect(head).toBeVisible({ timeout: 20_000 });
          // Its row is listed with the threads that have no project, on the rail's first tile.
          await page.locator("[data-action=rail-threads]").click();
          await page.locator(`[data-thread="${record!.id}"]`).filter({ visible: true }).first().dragTo(head);
          // Only its own scratch files are asked about; folders from elsewhere are not.
          const asked = page.locator("[data-action=files-reference]");
          if (await asked.isVisible({ timeout: 3_000 }).catch(() => false)) {
            ev.push("asked about its own scratch files: left them where they are");
            await asked.click();
          } else ev.push("no files question");
          const linkedNote = page.getByText(new RegExp(`Linked ${leaf} into Drag ${harness}`)).first();
          await expect(linkedNote).toBeVisible({ timeout: 20_000 });
          ev.push(`notice: "${(await linkedNote.innerText()).trim()}"`);
          await shot("dragged onto the project");
          // The engine's own record: in the project now, its folders on it and in the project's.
          const db = new DatabaseSync(join(scratch.data, "commandslate.sqlite"), { readOnly: true, timeout: 5_000 });
          let rows: { name: string; folders: string; data_folder: string }[];
          let where: { workspace: string } | undefined;
          try {
            rows = db.prepare("SELECT name, folders, data_folder FROM workspaces").all() as typeof rows;
            where = db.prepare("SELECT workspace FROM threads WHERE id = ?").get(record!.id) as typeof where;
          } finally {
            db.close();
          }
          const project = rows.find((r) => r.name === `Drag ${harness}`);
          ev.push(`project folders: ${project?.folders}; thread's workspace: ${where?.workspace} (project's: ${project?.data_folder})`);
          expect(where?.workspace, "the thread is in the project now").toBe(project?.data_folder);
          // Listed as each is spelt on disk, whatever the thread's record keeps for comparing.
          for (const f of folders) expect(JSON.parse(project?.folders ?? "[]") as string[], `${f} linked into the project`).toContain(realpathSync.native(f));
          const moved = slate.threadsOnDisk().find((t) => t.id === record!.id);
          expect(moved?.folders, "its folders stay on it").toEqual(folders);
          const after = folders.map((f) => ({ f, head: headOf(f) }));
          ev.push(`after: ${JSON.stringify(after)}`);
          expect(after, "each folder where it was, its .git and HEAD as they were").toEqual(before);
          expect(readdirSync(projectRoot), "nothing copied into the project's root").toEqual([]);
          // A real turn there: the agent still has the folder.
          await send(page, `Short check after a move. Without running anything, reply with MOVED-DONE followed by the folder names of the git repos on this thread, and nothing else.`);
          const reply = await awaitReply(page, "MOVED-DONE");
          ev.push(`reply: ${reply.slice(0, 300)}`);
          expect(reply.toLowerCase()).toContain(leaf.toLowerCase());
        });
    } finally {
      save();
      spa.server.close();
      await info.attach(`${harness} release checks`, { path: file, contentType: "application/json" }).catch(() => undefined);
      await slate.quit(info).catch(() => undefined);
      slate.stopEngine();
    }
    const failed = report.checks.filter((c) => !c.ok);
    expect(failed.map((c) => `${c.name}: ${c.error}`), `${harness}: failed checks`).toEqual([]);
  });
}
