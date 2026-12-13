// The outside agents loop, end to end: the real app and engine, its outside
// MCP endpoint over HTTP and a real Scoper turn, driven the way an outside
// agent (Claude Code, Codex) drives it with only the cs_* tools. It learns the
// project, reads the team, asks the Scoper and gets its reply and proposal
// back (never a card for the operator), is held to propose-only, starts the
// proposal once allowed, meets its budget, watches the thread, and is stopped
// from Settings. Tool approvals stay the operator's throughout.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";

import { expect, test } from "@playwright/test";

import { controlFrame, FrameReader } from "../../src/engine/frames.ts";
import { FRAME_CONTROL } from "../../src/engine/wire.ts";
import { createProject, makeScratch, nameProject, Slate, TURN_MS, writeStoryboard } from "../harness.ts";

const PROJECT = "todo-api";
/** The loop's verbs this feature adds, beside the thread verbs. */
const LOOP_VERBS = ["cs_project_read", "cs_team_list", "cs_team_read", "cs_team_ask", "cs_watch"];
/** The Scoper's model for its real turn: quick, as the rest of the suite's agents are. */
const SCOPER_MODEL = process.env.CS_E2E_SCOPER_MODEL ?? "haiku";
const ASK =
  "Scope one small change to the todo-api repo: add GET /health to src/server.js, answering 200 with the JSON {\"ok\":true}, plus a node:test test for it. " +
  "It is concrete and needs no questions: propose the thread now.";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let slate: Slate;
const results: Record<string, string> = {};
let repo = "";
let workspaceDir = "";
/** The endpoint's URL, as the app publishes it. */
let url = "";
const tokens: { full: string; read: string } = { full: "", read: "" };
let fullId = "";
let scoperId = "";
/** The Scoper's proposal, as cs_team_ask returned it. */
let proposal: { title: string; repo?: string; branch: string; brief: string; fromTeammate: string } | undefined;
let started = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  slate = new Slate(makeScratch());
  await slate.launch();
});

test.afterEach(async ({}, info) => {
  results[info.title] = info.status ?? "unknown";
  if (info.status !== info.expectedStatus) await slate.step(info, "failed here").catch(() => undefined);
});

test.afterAll(async ({}, info) => {
  await slate.quit(info).catch(() => undefined);
  slate.stopEngine();
  console.log(`storyboard: ${writeStoryboard(results)}`);
});

type Message = Record<string, unknown>;

/** One request on the engine's control socket, as a window sends it, after its hello. */
async function engineAsk(type: string, fields: Message = {}): Promise<Message> {
  const { port, token } = JSON.parse(readFileSync(join(slate.scratch.data, "daemon.endpoint"), "utf8")) as { port: number; token: string };
  const socket = connect(port, "127.0.0.1");
  const reader = new FrameReader();
  const waiting = new Map<number, (m: Message) => void>();
  socket.on("data", (chunk) => {
    for (const frame of reader.push(chunk)) {
      if (frame.kind === FRAME_CONTROL && typeof frame.message.id === "number") waiting.get(frame.message.id)?.(frame.message);
    }
  });
  const ask = (id: number, message: Message) =>
    new Promise<Message>((done, fail) => {
      waiting.set(id, done);
      socket.write(controlFrame({ ...message, id }));
      setTimeout(() => fail(new Error(`no reply to ${String(message.type)}`)), 15_000).unref();
    });
  try {
    await new Promise<void>((done, fail) => socket.once("connect", done).once("error", fail));
    const welcome = await ask(1, { type: "hello", token });
    expect(welcome.type).toBe("welcome");
    const answer = await ask(2, { ...fields, type });
    if (answer.type === "error") throw new Error(`${type}: ${String(answer.message)}`);
    return answer;
  } finally {
    socket.destroy();
  }
}

type Agent = { id: string; name: string; level: string; autonomy: string; maxRunning: number; maxPerDay: number; started: { threadId: string; title: string; running: boolean }[] };

async function outsideAction(fields: Message): Promise<{ agents: Agent[]; token?: string }> {
  return (await engineAsk("outsideAgentAction", fields)) as never;
}

type Called = { text: string; data: Message; isError: boolean };

/** One JSON-RPC call to the endpoint as [token]'s agent. */
async function rpc(token: string, method: string, params: Message = {}): Promise<Message> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  expect(response.status, `${method} answered ${response.status}`).toBe(200);
  const raw = await response.text();
  // Streamable HTTP may answer as one SSE event.
  const body = raw.startsWith("{") ? raw : raw.split("\n").find((l) => l.startsWith("data:"))!.slice(5);
  const parsed = JSON.parse(body) as Message;
  expect(parsed.error, `${method}: ${JSON.stringify(parsed.error)}`).toBeUndefined();
  return parsed.result as Message;
}

/** A cs_* tool, called from inside the repo as an agent working there would. */
async function tool(token: string, name: string, args: Message = {}): Promise<Called> {
  const result = await rpc(token, "tools/call", { name, arguments: { cwd: repo, ...args } });
  const text = (result.content as { text: string }[]).map((c) => c.text).join("\n");
  return { text, data: (result.structuredContent ?? {}) as Message, isError: result.isError === true };
}

/** Asks the Scoper, then waits on its reply until its turn ends: the timeouts an agent meets on a slow turn. */
async function askScoper(message?: string): Promise<Called> {
  const deadline = Date.now() + TURN_MS;
  let answer = await tool(tokens.full, "cs_team_ask", { teammate: "scoper", timeout: 120, ...(message ? { message } : {}) });
  while (answer.data.status === "timeout" && Date.now() < deadline) answer = await tool(tokens.full, "cs_team_ask", { teammate: "scoper", timeout: 120 });
  return answer;
}

/** Opens Settings at Connections, where Outside agents is, from the app menu. */
async function openOutsideAgents(): Promise<void> {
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
  await slate.page.locator("[data-category=connections]").click();
  await slate.page.locator(`[data-outside-agent="${fullId}"]`).scrollIntoViewIfNeeded();
}

test("first run: a space with one project, its endpoint up", async ({}, info) => {
  const { page } = slate;
  await expect(page.getByText("Before you start")).toBeVisible({ timeout: 30_000 });
  await page.locator("[data-action=not-now]").first().click();
  await page.locator("[data-action=not-now]").first().click();
  await page.getByRole("button", { name: "Choose…" }).click();
  await expect(page.getByText("3 of 3 done")).toBeVisible();
  await page.locator("[data-action=continue]").click();
  const spaceDir = `${slate.scratch.spaces}/default-space`;
  const shown = spaceDir.startsWith(`${homedir()}/`) ? spaceDir.slice(homedir().length + 1) : spaceDir;
  await expect(page.getByText(shown).first()).toBeVisible();
  await nameProject(page, PROJECT);
  await createProject(page);
  await expect(page.getByText(/· 1 folder$/)).toBeVisible();
  repo = join(spaceDir, PROJECT);
  await expect.poll(() => existsSync(join(repo, ".git"))).toBe(true);
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "README.md"), "# todo-api\n\nA tiny Node HTTP API that keeps todos in memory.\n\nRun `npm start`; test with `npm test`.\n");
  writeFileSync(join(repo, "package.json"), `${JSON.stringify({ name: PROJECT, version: "0.1.0", type: "module", scripts: { start: "node src/server.js", test: "node --test" } }, null, 2)}\n`);
  writeFileSync(
    join(repo, "src/server.js"),
    'import http from "node:http";\n\nconst todos = [];\n\nexport const server = http.createServer((req, res) => {\n  if (req.method === "GET" && req.url === "/todos") return res.end(JSON.stringify(todos));\n  res.statusCode = 404;\n  res.end();\n});\n\nif (process.argv[1] === new URL(import.meta.url).pathname) server.listen(process.env.PORT ?? 3000);\n',
  );
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=CommandSlate e2e", "-c", "user.email=e2e@commandslate.invalid", "commit", "-m", "chore: first commit");
  // The window hosts the endpoint while it is open, on 47615 or the next free port.
  const published = join(slate.scratch.data, "outside-agents", "endpoint.json");
  await expect.poll(() => existsSync(published), { timeout: 30_000 }).toBe(true);
  url = (JSON.parse(readFileSync(published, "utf8")) as { url: string }).url;
  await slate.step(info, "Project made; the outside endpoint is up");
});

test("endpoint: an approved agent sees the loop's tools and its playbook", async () => {
  const full = await outsideAction({ action: "mint", name: "Claude Code", level: "full" });
  tokens.full = full.token!;
  fullId = full.agents.find((a) => a.name === "Claude Code")!.id;
  tokens.read = (await outsideAction({ action: "mint", name: "Reader", level: "read" })).token!;
  const agent = full.agents.find((a) => a.id === fullId)!;
  // Propose-only, two running, five a day: what a new agent gets.
  expect([agent.autonomy, agent.maxRunning, agent.maxPerDay]).toEqual(["propose", 2, 5]);

  const init = await rpc(tokens.full, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } });
  expect(String(init.instructions)).toContain("cs_team_ask");
  const listed = ((await rpc(tokens.full, "tools/list")).tools as { name: string }[]).map((t) => t.name);
  for (const verb of LOOP_VERBS) expect(listed).toContain(verb);
});

test("project: cs_project_read describes the repo as an agent needs it", async () => {
  const read = await tool(tokens.full, "cs_project_read", { repo: PROJECT, skipRequests: true });
  expect(read.isError, read.text).toBe(false);
  expect(read.text).toContain("todo-api");
  expect(read.text).toContain("keeps todos in memory");
  expect(read.text).toMatch(/node/i);
});

test("team: cs_team_list and cs_team_read show the Scoper, idle", async () => {
  const list = await tool(tokens.full, "cs_team_list");
  expect(list.isError, list.text).toBe(false);
  const mates = list.data.teammates as { id: string; name: string; role: string }[];
  const scoper = mates.find((m) => m.role === "scoper");
  expect(scoper, list.text).toBeTruthy();
  scoperId = scoper!.id;
  // The space's store: the one workspace the run has.
  const stores = readdirSync(join(slate.scratch.data, "workspaces"));
  expect(stores).toHaveLength(1);
  workspaceDir = join(slate.scratch.data, "workspaces", stores[0]!);

  const read = await tool(tokens.full, "cs_team_read", { teammate: "scoper" });
  expect(read.isError, read.text).toBe(false);
  expect(read.text).toContain(scoper!.name);
  expect(["asleep", "idle"]).toContain(read.data.state);
});

test("read level: may read the team, not ask it or start threads", async () => {
  const ask = await tool(tokens.read, "cs_team_ask", { teammate: "scoper", message: "hello" });
  expect(ask.isError).toBe(true);
  expect(ask.text).toContain("ask a teammate");
  const start = await tool(tokens.read, "cs_thread_start", { message: "Do something" });
  expect(start.isError).toBe(true);
  expect((await tool(tokens.read, "cs_team_list")).isError).toBe(false);
});

test("teammate: the Scoper's real reply and proposal come back to the asker, not as a card", async ({}, info) => {
  test.setTimeout(TURN_MS * 3);
  // Its turn on a quick model, as the suite's other agents are.
  const file = join(workspaceDir, "team.json");
  const team = JSON.parse(readFileSync(file, "utf8")) as { teammates: Message[] };
  for (const mate of team.teammates) if (mate.role === "scoper") Object.assign(mate, { providerId: "claude", model: SCOPER_MODEL });
  writeFileSync(file, JSON.stringify(team, null, 2));

  let answer = await askScoper(ASK);
  // A Scoper may still ask; the agent answers from what it knows, as the playbook says.
  for (let round = 0; round < 2 && answer.data.status === "ok" && (answer.data.proposals as unknown[]).length === 0; round += 1) {
    answer = await askScoper("Take your recommended answers to anything you asked, and propose the thread now.");
  }
  expect(answer.data.status, answer.text).toBe("ok");
  // The call's outcome is `status`; the Scoper's own turn is `teammateStatus`.
  expect(["working", "failed", "needs_operator", undefined], answer.text).not.toContain(answer.data.teammateStatus);
  expect(String(answer.data.reply).length, answer.text).toBeGreaterThan(0);
  const proposals = answer.data.proposals as NonNullable<typeof proposal>[];
  expect(proposals, answer.text).toHaveLength(1);
  proposal = proposals[0]!;
  expect(proposal.brief.length).toBeGreaterThan(20);
  expect(proposal.branch).toMatch(/^(feature|hotfix|chore|docs)\//);

  // Settled as the agent's: nothing waits on the operator's desk, and the Scoper is free again.
  const now = await tool(tokens.full, "cs_team_read", { teammate: "scoper" });
  expect(now.data.proposal, now.text).toBeUndefined();
  expect(now.data.working, now.text).toBe(false);
  expect(now.data.pending, now.text).toEqual([]);

  // The talk was in the agent's own chat with the Scoper: the operator's stays empty and lists it.
  const operators = await engineAsk("readTeammateChat", { workspaceDir, teammateId: scoperId });
  expect(operators.messages, JSON.stringify(operators.messages)).toEqual([]);
  expect((operators.outsideChats as { agentId: string }[]).map((c) => c.agentId)).toEqual([fullId]);
  const agents = await engineAsk("readTeammateChat", { workspaceDir, teammateId: scoperId, outsideAgentId: fullId });
  expect((agents.messages as unknown[]).length).toBeGreaterThan(1);
  expect(agents.proposal).toBeUndefined();
  await slate.step(info, "The Scoper answered the outside agent");
});

test("guardrails: propose-only holds cs_thread_start, starting nothing", async () => {
  const before = slate.threadsOnDisk().length;
  const start = await tool(tokens.full, "cs_thread_start", { ...proposal, repo: [PROJECT] });
  expect(start.isError).toBe(true);
  expect(start.text).toContain("propose only");
  expect(slate.threadsOnDisk()).toHaveLength(before);
});

test("guardrails: allowed to start, the proposal starts as the Scoper's thread, within budget", async () => {
  const set = await outsideAction({ action: "setGuardrails", agentId: fullId, autonomy: "start", maxRunning: 1, maxPerDay: 5 });
  expect(set.agents.find((a) => a.id === fullId)!.autonomy).toBe("start");

  const start = await tool(tokens.full, "cs_thread_start", { ...proposal, repo: [PROJECT], provider: "claude", model: SCOPER_MODEL });
  expect(start.isError, start.text).toBe(false);
  started = String(start.data.id);
  expect(started).toMatch(/\S/);
  await expect.poll(() => slate.threadsOnDisk().find((t) => t.id === started)?.fromTeammate as { name?: string } | undefined).toBeTruthy();

  // One running at once: the second is over budget, and says so with its numbers.
  const again = await tool(tokens.full, "cs_thread_start", { message: "Another piece", repo: [PROJECT] });
  expect(again.isError).toBe(true);
  expect(again.text).toContain("Over budget: 1 of the threads");
});

test("watch: cs_watch answers when the started thread needs attention, with one status", async () => {
  test.setTimeout(TURN_MS * 2);
  const deadline = Date.now() + TURN_MS;
  let watched = await tool(tokens.full, "cs_watch", { ids: [started], timeout: 120 });
  while (watched.data.status === "timeout" && Date.now() < deadline) watched = await tool(tokens.full, "cs_watch", { ids: [started], timeout: 120 });
  expect(watched.isError, watched.text).toBe(false);
  const read = await tool(tokens.full, "cs_thread_read", { id: started });
  // An approval it meets is the operator's: needs_operator, never answered here.
  expect(["finished", "idle", "needs_operator", "blocked"], read.text).toContain(String(read.data.threadStatus));
});

test("settings: the agent's guardrails and its thread show, and Stop all stops it", async ({}, info) => {
  const { page } = slate;
  await openOutsideAgents();
  await slate.step(info, "Settings > Outside agents: the agent with its guardrails");
  await page.locator(`[data-outside-agent="${fullId}"] [data-action=outside-guardrails]`).click();
  const sheet = page.locator(`[data-outside-guardrails="${fullId}"]`);
  await expect(sheet.locator(`[data-started-thread="${started}"]`)).toBeVisible();
  await slate.step(info, "Guardrails: autonomy, budgets and the thread it started");
  const stopAll = sheet.locator("[data-action=outside-stop-all]");
  if (await stopAll.count()) {
    await stopAll.click();
    await page.locator("[data-action=confirm]").click();
  }
  const agent = (await engineAsk("outsideAgents")) as unknown as { agents: Agent[] };
  const mine = agent.agents.find((a) => a.id === fullId)!;
  expect(mine.started.map((s) => s.threadId)).toEqual([started]);
  // Stopped frees its place in the budget, and the sheet says so.
  expect(mine.started.every((s) => !s.running)).toBe(true);
  if (await stopAll.count()) await expect(sheet.locator(`[data-started-thread="${started}"]`)).toContainText("Stopped");
  await slate.step(info, "After Stop all");
});
