// The bundled Issues plugin's own scripts, run as its frame runs them (one
// context, manifest order) against a `cs` that keeps storage and secrets in
// memory and can be made slow, failing or offline.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const ROOT = new URL("../../../../bundled-plugins/issues/", import.meta.url);
const MANIFEST = JSON.parse(readFileSync(new URL("plugin.json", ROOT), "utf8")) as { main: string[] };

type Component = { id: string; component: string; [k: string]: unknown };
type Listener = (payload: unknown) => unknown;

const DIR = "/work/space";
const GH = "github:42";
const never = () => new Promise<never>(() => undefined);
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function issue(n: number, updatedAt = new Date(Date.UTC(2026, 11, 1, 9, n)).toISOString()) {
  return { provider: "github", connectionId: GH, id: `i${n}`, key: `o/r#${n}`, title: `Issue ${n}`, url: `https://github.com/o/r/issues/${n}`, updatedAt, stateType: "unstarted", stateName: "Open" };
}

/** A running copy of the plugin, with what it drew, counted and logged. */
function plugin(opts: { connected?: boolean; cached?: ReturnType<typeof issue>[]; fetchedAt?: string } = {}) {
  const storage = new Map<string, unknown>();
  const secrets = new Map<string, string>();
  if (opts.connected !== false) {
    secrets.set("cs_integrations", JSON.stringify([{ provider: "github", externalId: "42", label: "octo", connectedAt: "2026-01-01T00:00:00.000Z" }]));
    secrets.set(`cs_integration_${GH}`, JSON.stringify({ accessToken: "t", refreshToken: null, expiresAt: null, scope: null }));
  }
  if (opts.cached) storage.set("cache", { fetchedAt: opts.fetchedAt ?? "2026-12-01T10:00:00.000Z", issues: { [GH]: opts.cached } });
  const listeners = new Map<string, Set<Listener>>();
  const windowListeners = new Map<string, Listener[]>();
  const s = {
    renders: [] as Component[][],
    counts: [] as (number | null)[],
    logs: [] as string[],
    /** Host behaviour the test can change: each returns undefined to act normally. */
    storageGet: (_key: string): Promise<unknown> | undefined => undefined,
    secretGet: (_key: string): Promise<unknown> | undefined => undefined,
    render: (_list: Component[]): Promise<unknown> | undefined => undefined,
    /** The CommandSlate API (the tracker calls are stubbed on the provider objects): offline to start. */
    fetch: (): Promise<unknown> => Promise.reject(new Error("offline")),
    /** The workspace's teammates and threads, and what a thread start answers. */
    team: [] as { id: string; name: string; role: string | null }[],
    threads: [] as { id: string; title: string; folders?: string[] }[],
    startThread: async (_options: Record<string, unknown>): Promise<string | null> => null,
    started: [] as Record<string, unknown>[],
    /** Each cs.team.add, as asked. */
    teamAdds: [] as Record<string, unknown>[],
    /** Each card shown, and each notification as [kind, text]. */
    cards: [] as { id: string; components: Component[] }[],
    notified: [] as [string, string][],
    storage,
    secrets,
  };
  const ok = async () => null;
  const cs = {
    on: (event: string, fn: Listener) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
      return () => listeners.get(event)!.delete(fn);
    },
    page: () => ({
      render: (list: Component[]) => s.render(list) ?? (s.renders.push(list), Promise.resolve(null)),
      data: ok,
      count: async (n: number | null, space?: string) => {
        if (!space) s.counts.push(n);
        return null;
      },
      marks: ok,
    }),
    handle: () => undefined,
    http: { fetch: () => s.fetch() },
    secrets: {
      get: (key: string) => s.secretGet(key) ?? Promise.resolve(secrets.get(key) ?? null),
      set: async (key: string, value: string) => void secrets.set(key, value),
      delete: async (key: string) => void secrets.delete(key),
    },
    storage: {
      get: (key: string) => s.storageGet(key) ?? Promise.resolve(structuredClone(storage.get(key) ?? null)),
      set: async (key: string, value: unknown) => void (value === null ? storage.delete(key) : storage.set(key, structuredClone(value))),
    },
    oauth: { signIn: never, cancel: ok },
    open: ok,
    asset: ok,
    readFile: ok,
    ui: { notify: async (kind: string, text: string) => void s.notified.push([kind, text]), confirm: ok },
    workspace: { current: async () => ({ dir: DIR, name: "space", folders: [] }), list: async () => [{ dir: DIR, name: "space" }] },
    threads: {
      list: async () => structuredClone(s.threads),
      open: ok,
      start: (options: Record<string, unknown>) => (s.started.push(structuredClone(options)), s.startThread(options)),
      branches: async () => [],
    },
    repos: { list: async () => [] },
    team: { list: async () => structuredClone(s.team), add: async (o: Record<string, unknown>) => void s.teamAdds.push(structuredClone(o)), trigger: ok },
    data: { query: async () => [] },
    badges: { set: ok },
    cards: { show: async (card: { id: string; components: Component[] }) => void s.cards.push(structuredClone(card)), clear: ok },
    agents: { context: ok, note: ok },
    tools: { handle: () => undefined },
    hooks: { on: () => undefined },
    themes: {},
    backdrops: {},
    files: {},
    settings: { get: async () => ({}) },
    icons: { pack: async () => "lucide" },
    log: async (...parts: unknown[]) => void s.logs.push(parts.map(String).join(" ")),
  };
  const context = vm.createContext({
    cs,
    console,
    setTimeout: unref(setTimeout as (fn: () => void, ms?: number) => ReturnType<typeof setTimeout>),
    clearTimeout,
    setInterval: unref(setInterval as (fn: () => void, ms?: number) => ReturnType<typeof setTimeout>),
    clearInterval,
    queueMicrotask,
    structuredClone,
    TextEncoder,
    crypto: globalThis.crypto,
    btoa,
    window: { addEventListener: (event: string, fn: Listener) => windowListeners.set(event, [...(windowListeners.get(event) ?? []), fn]) },
  });
  for (const script of MANIFEST.main) vm.runInContext(readFileSync(new URL(script, ROOT), "utf8"), context, { filename: script });
  return {
    s,
    /** Evaluates [code] in the plugin's own scope. */
    run: <T = unknown>(code: string): T => vm.runInContext(code, context) as T,
    emit: async (event: string, payload: unknown) => {
      for (const fn of listeners.get(event) ?? []) await fn(payload);
    },
    windowEvent: (event: string) => (windowListeners.get(event) ?? []).forEach((fn) => fn(undefined)),
    lastRender: () => s.renders.at(-1) ?? [],
    /** Stops the plugin's timers so the test process can end. */
    stop: () => vm.runInContext("for (const k of Object.keys(TIMERS)) { clearInterval(TIMERS[k]); TIMERS[k] = null } clearInterval(askTimer); askTimer = null; recovered()", context),
  };
}

// Copied into this realm: arrays made in the plugin's context aren't deep-equal to ours.
const ids = (list: Component[]) => [...list].map((c) => c.id);
const rowsOf = (list: Component[]) => [...list].filter((c) => c.component === "ItemRow").map((c) => c.itemKey);
/** The plugin's timers, unref'd: a test ends whatever the plugin still has scheduled. */
const unref =
  <A extends unknown[]>(start: (...args: A) => ReturnType<typeof setTimeout>) =>
  (...args: A) => {
    const timer = start(...args);
    timer.unref?.();
    return timer;
  };

/** Waits until [check] holds, a few seconds at most. */
async function until(check: () => unknown, what: string) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await tick(10);
  }
  assert.fail(`never: ${what}`);
}

test("a page that can't be built is drawn from the last good one, with a notice and Retry", async () => {
  const p = plugin({ cached: [issue(1), issue(2)] });
  p.run(`GitHub.assigned = async () => ${JSON.stringify([issue(1), issue(2)])}; GitHub.hasInstallations = async () => true;`);
  try {
    await until(() => p.run("UI.booted") && !p.run("UI.refreshing"), "booted and read");
    await p.run("draw()");
    assert.ok(ids(p.lastRender()).includes("split"));
    // The connections a space shows can't be read: components() throws.
    p.s.storageGet = (key) => (key.endsWith(":connections") ? Promise.reject(new Error("storage broke")) : undefined);
    await p.run("draw()");
    const list = p.lastRender();
    const root = list.find((c) => c.id === "root")!;
    assert.equal((root.children as string[])[0], "n_problem");
    assert.ok(ids(list).includes("split"), "the last good list is still drawn under the notice");
    const notice = list.find((c) => c.id === "n_problem")!;
    assert.equal(notice.name, "retry");
    assert.equal(p.run("UI.problem"), true);
    // Once is not "broken": nothing marks the plugin failed yet.
    assert.ok(!p.s.logs.some((l) => l.startsWith("error:")));
    await p.run("draw()");
    await p.run("draw()");
    assert.equal(p.s.logs.filter((l) => l.startsWith("error:")).length, 1, "a fault that keeps happening is logged as an error once");
    // The store answers again: Retry draws the real page.
    p.s.storageGet = () => undefined;
    await p.emit("action", { page: "issues", name: "retry", context: {} });
    await until(() => !ids(p.lastRender()).includes("n_problem"), "the notice goes");
    assert.equal(p.run("UI.problem"), false);
  } finally {
    p.stop();
  }
});

test("with no good page yet, the fallback lists the cached issues", async () => {
  const p = plugin({ cached: [issue(1), issue(2)] });
  try {
    await until(() => p.run("UI.booted"), "booted");
    p.run("lastGood = null; components = async () => { throw new TypeError('x is undefined') }");
    await p.run("draw()");
    const list = p.lastRender();
    assert.deepEqual(rowsOf(list), ["o/r#2", "o/r#1"]);
    assert.ok(ids(list).includes("n_problem"));
  } finally {
    p.stop();
  }
});

test("a timed-out host call fails its job and the serial queue moves on", async () => {
  const p = plugin({ connected: false });
  try {
    const first = p.run<Promise<unknown>>("serial('q', () => new Promise(() => {}), 30)");
    const second = p.run<Promise<unknown>>("serial('q', async () => 42, 30)");
    await assert.rejects(first, /timed out/);
    assert.equal(await second, 42);
    // A job that throws at once rejects the same way and frees the queue too.
    await assert.rejects(p.run<Promise<unknown>>("serial('q', () => { throw new Error('sync') })"), /sync/);
    assert.equal(await p.run<Promise<unknown>>("serial('q', async () => 'after')"), "after");
  } finally {
    p.stop();
  }
});

test("refreshing is never left on when the read fails", async () => {
  const p = plugin({ cached: [issue(1)] });
  try {
    await until(() => p.run("UI.booted"), "booted");
    p.run("issuesOf = async () => { throw new TrackerError('unavailable', 'timed out') }");
    await p.run("reload(true)");
    assert.equal(p.run("UI.refreshing"), false);
  } finally {
    p.stop();
  }
});

test("load() reads again after a failed read, instead of remembering the failure", async () => {
  const p = plugin();
  try {
    await until(() => p.run("UI.booted"), "booted");
    p.run("T.loaded = null; T.connections = []");
    let fail = true;
    p.s.secretGet = (key) => (key === "cs_integrations" && fail ? Promise.reject(new Error("secretGet timed out")) : undefined);
    await assert.rejects(p.run<Promise<unknown>>("load()"), /timed out/);
    assert.equal(p.run("T.connections.length"), 0);
    assert.equal(p.run("T.loaded"), null, "the failure is not remembered");
    fail = false;
    await p.run("load()");
    assert.equal(p.run("T.connections.length"), 1);
    assert.equal(p.run(`T.statuses.get(${JSON.stringify(GH)})`), "connected");
  } finally {
    p.stop();
  }
});

test("the count is sent even when the page can't be rendered, and is no number before anything is read", async () => {
  const p = plugin({ cached: [issue(1), issue(2), issue(3)] });
  try {
    await until(() => p.run("UI.booted"), "booted");
    assert.equal(p.s.counts.at(-1), 3);
    // Nothing read for this space: unknown, so no badge rather than a 0.
    p.run("UI.reply = null");
    await p.run("draw()");
    assert.equal(p.s.counts.at(-1), null);
    // The host refuses every render; the count still moves.
    p.s.render = () => Promise.reject(new Error("render refused"));
    p.run(`UI.reply = { issues: [${JSON.stringify(issue(1))}], links: [], fetchedAt: null, capped: false }`);
    await p.run("draw()");
    assert.equal(p.s.counts.at(-1), 1);
  } finally {
    p.stop();
  }
});

test("offline, the cached issues show with when they were read, and come back on their own once online", async () => {
  const p = plugin({ cached: [issue(1)] });
  let online = false;
  p.run("GitHub.hasInstallations = async () => true");
  // Bound in the plugin's scope, so the plugin's own TrackerError is thrown.
  p.run("globalThis.__assigned = []");
  p.run("GitHub.assigned = async () => { if (!globalThis.__online) throw new TrackerError('unavailable'); return globalThis.__assigned }");
  try {
    await until(() => p.run("UI.booted") && !p.run("UI.refreshing"), "booted and read");
    assert.deepEqual(rowsOf(p.lastRender()), ["o/r#1"]);
    const offline = p.lastRender().find((c) => c.id === "n_offline_all");
    assert.ok(offline, "one notice says the trackers are out of reach");
    assert.match(String(offline.text), /loaded at/);
    assert.ok(p.run("offlineTimer !== null"), "a read again is on its way");
    // Back online: told by the window, read at once.
    online = true;
    p.s.fetch = async () => ({ status: 200, headers: {}, body: JSON.stringify({ providers: [] }) });
    p.run(`globalThis.__online = ${online}; globalThis.__assigned = [${JSON.stringify(issue(5, new Date().toISOString()))}]`);
    p.windowEvent("online");
    await until(() => rowsOf(p.lastRender()).includes("o/r#5"), "the fresh issues are drawn");
    assert.ok(!ids(p.lastRender()).includes("n_offline_all"));
    assert.equal(p.run("offlineTimer"), null);
    // And what was read is kept for the next start.
    const kept = p.s.storage.get("cache") as { issues: Record<string, { key: string }[]> };
    assert.deepEqual(kept.issues[GH]!.map((i) => i.key), ["o/r#5"]);
  } finally {
    p.stop();
  }
});

test("a page shown on stale issues reads them again", async () => {
  const p = plugin({ cached: [issue(1)] });
  p.run("GitHub.hasInstallations = async () => true; GitHub.assigned = async () => []");
  try {
    await until(() => p.run("UI.booted") && !p.run("UI.refreshing"), "booted and read");
    p.run("UI.reply.fetchedAt = new Date(Date.now() - 10 * 60 * 1000).toISOString(); UI.lastTried = 0");
    const before = p.run<number>("UI.lastTried");
    await p.emit("pageShown", { page: "issues" });
    assert.ok(p.run<number>("UI.lastTried") > before, "the trackers were asked");
    // Freshly read: a glance at the page asks nothing.
    await until(() => !p.run("UI.refreshing"), "read");
    const after = p.run<number>("UI.lastTried");
    await p.emit("pageShown", { page: "issues" });
    assert.equal(p.run<number>("UI.lastTried"), after);
  } finally {
    p.stop();
  }
});

test("a start whose connections can't be read draws a notice with Retry, and opens once they can", async () => {
  let keychainDown = true;
  const p = plugin({ cached: [issue(1)] });
  p.s.secretGet = () => (keychainDown ? Promise.reject(new Error("secretGet timed out")) : undefined);
  p.run(`GitHub.hasInstallations = async () => true; GitHub.assigned = async () => ${JSON.stringify([issue(1)])}`);
  try {
    await until(() => ids(p.lastRender()).includes("n_problem"), "the notice is drawn");
    assert.equal(p.run("UI.booted"), false);
    assert.ok(p.run("recoverTimer !== null"), "a try again is on its way");
    assert.ok(!p.s.logs.some((l) => l.startsWith("error:")), "a keychain that did not answer is not a failed plugin");
    keychainDown = false;
    // The operator opens the page: it tries again at once.
    await p.emit("pageShown", { page: "issues" });
    await until(() => p.run("UI.booted") && rowsOf(p.lastRender()).includes("o/r#1"), "the list is drawn");
    assert.ok(!ids(p.lastRender()).includes("n_problem"));
  } finally {
    p.stop();
  }
});

test("the cache is kept under its budget, newest rows first", async () => {
  const p = plugin({ connected: false });
  try {
    const long = "x".repeat(5000);
    const rows = Array.from({ length: 40 }, (_, n) => ({ ...issue(n), description: long }));
    const fitted = p.run<(issues: unknown, budget: number) => Record<string, { key: string; description: string | null }[]>>("fitCache")(
      { [GH]: structuredClone(rows) },
      60_000,
    );
    assert.ok(JSON.stringify(fitted).length <= 60_000);
    // Shortened before any row goes.
    assert.equal(fitted[GH]!.length, 40);
    assert.ok(fitted[GH]!.every((r) => (r.description ?? "").length <= 501));
    const tight = p.run<(issues: unknown, budget: number) => Record<string, { key: string }[]>>("fitCache")({ [GH]: structuredClone(rows) }, 3_000);
    assert.ok(JSON.stringify(tight).length <= 3_000);
    assert.ok(tight[GH]!.length > 0 && tight[GH]!.length < 40);
    // The least recently updated went.
    assert.equal(tight[GH]!.at(-1)!.key, "o/r#39");
    assert.ok(!tight[GH]!.some((r) => r.key === "o/r#0"));
  } finally {
    p.stop();
  }
});

// ---- a filed ticket's card: Pass to <builder>

const BOB = { id: "mate-b", name: "Bob", role: "builder" };
const BEA = { id: "mate-e", name: "Bea", role: "builder" };
const CARLOS = { id: "mate-c", name: "Carlos", role: "scoper" };

/** A plugin with Carlos's ticket o/r#1 filed, its card not yet passed on, and [team] in the space. */
async function filedTicket(team: (typeof BOB)[]) {
  const p = plugin({ connected: false });
  p.s.team = team;
  p.s.storage.set(`ws:${DIR}:proposals`, [
    { id: "p1", teammateId: CARLOS.id, connectionId: GH, teamId: "42", team: null, title: "Issue 1", description: "", priority: 0, labels: [], repos: ["/work/space/app"], state: "filed", issue: issue(1) },
  ]);
  await until(() => p.run("UI.booted") && p.s.cards.some((c) => c.id === "p1"), "the card is shown");
  return p;
}

const lastCard = (p: ReturnType<typeof plugin>) => p.s.cards.filter((c) => c.id === "p1").at(-1)!.components;
/** The card's actions as "label (variant)". */
const actionsOf = (p: ReturnType<typeof plugin>) =>
  lastCard(p)
    .filter((c) => c.component === "Action")
    .map((c) => `${c.label}${c.variant ? ` (${c.variant})` : ""}`);
const badgesOf = (p: ReturnType<typeof plugin>) =>
  lastCard(p)
    .filter((c) => c.component === "Badge")
    .map((c) => c.text);
const pass = (p: ReturnType<typeof plugin>, teammateId: string) => p.emit("action", { page: "card-p1", name: "passTo", context: { teammateId } });

test("with no builder, a filed ticket's card offers Start thread first, and a builder to add", async () => {
  const p = await filedTicket([CARLOS]);
  try {
    assert.deepEqual(actionsOf(p), ["Start thread (primary)", "Add a builder", "Open in GitHub", "Dismiss (quiet)"]);
    // Add a builder opens the New teammate form on the Builder preset.
    await p.emit("action", { page: "card-p1", name: "addBuilder", context: {} });
    assert.deepEqual(p.s.teamAdds, [{ role: "builder" }]);
    // Once it is saved the team changes, and the card offers the work to them.
    p.s.team = [CARLOS, BOB];
    await p.emit("team", null);
    await until(() => actionsOf(p)[0] === "Pass to Bob (primary)", "the card offers Bob the work");
    assert.deepEqual(actionsOf(p), ["Pass to Bob (primary)", "Start thread", "Open in GitHub", "Dismiss (quiet)"]);
  } finally {
    p.stop();
  }
});

test("with a builder, a filed ticket's card passes it to them as their own thread", async () => {
  const p = await filedTicket([CARLOS, BOB]);
  try {
    assert.deepEqual(actionsOf(p), ["Pass to Bob (primary)", "Start thread", "Open in GitHub", "Dismiss (quiet)"]);
    p.s.startThread = async () => {
      p.s.threads.push({ id: "th-1", title: "Issue 1", folders: ["/work/space/app"] });
      return "th-1";
    };
    await pass(p, BOB.id);
    const [options] = p.s.started;
    assert.equal(options!.teammateId, BOB.id);
    assert.equal(options!.title, "Issue 1");
    assert.deepEqual(options!.repos, ["/work/space/app"]);
    assert.ok(String(options!.brief).includes("o/r#1") && String(options!.brief).includes("https://github.com/o/r/issues/1"), String(options!.brief));
    assert.ok(!("briefRequest" in options!), "a builder's thread opens no dialog to ask for the brief");
    // The card shows who builds it in one badge, and the title once, on its own line.
    assert.deepEqual(actionsOf(p), ["Open thread (primary)", "Open in GitHub", "Dismiss (quiet)"]);
    assert.deepEqual(badgesOf(p), ["Filed · o/r#1", "GitHub", "Bob is building"]);
    assert.equal(lastCard(p).filter((c) => String(c.text ?? "").includes("Issue 1")).length, 1, "the title is shown once");
    const kept = (p.s.storage.get(`ws:${DIR}:proposals`) as { threadId: string; builder: { id: string } }[])[0]!;
    assert.equal(kept.threadId, "th-1");
    assert.equal(kept.builder.id, BOB.id);
  } finally {
    p.stop();
  }
});

test("a filed ticket's thread badge says how the thread stands, and who works it", async () => {
  const p = await filedTicket([CARLOS, BOB]);
  try {
    p.s.startThread = async () => {
      p.s.threads.push({ id: "th-1", title: "Issue 1", folders: ["/work/space/app"] });
      return "th-1";
    };
    await pass(p, BOB.id);
    // Its agent filed the work as done: the badge says so.
    p.s.threads = [{ id: "th-1", title: "Issue 1", folders: ["/work/space/app"], finished: "Shipped" } as (typeof p.s.threads)[number]];
    await p.emit("threads", null);
    await until(() => badgesOf(p).at(-1) === "Bob · done", "the badge says Bob is done");
    // No builder owns it: the badge says only that it is in a thread.
    p.s.storage.set(`ws:${DIR}:proposals`, [{ ...(p.s.storage.get(`ws:${DIR}:proposals`) as object[])[0]!, builder: undefined }]);
    p.s.threads = [{ id: "th-1", title: "Issue 1", folders: ["/work/space/app"] }];
    await p.emit("threads", null);
    await until(() => badgesOf(p).at(-1) === "In a thread", "the badge says it is in a thread");
  } finally {
    p.stop();
  }
});

test("with two builders, each is offered, the first as the main way on", async () => {
  const p = await filedTicket([BOB, CARLOS, BEA]);
  try {
    assert.deepEqual(actionsOf(p), ["Pass to Bob (primary)", "Pass to Bea", "Start thread", "Open in GitHub", "Dismiss (quiet)"]);
    p.s.startThread = async () => "th-2";
    await pass(p, BEA.id);
    assert.equal(p.s.started[0]!.teammateId, BEA.id);
  } finally {
    p.stop();
  }
});

test("a builder's refused start says why and leaves the card as it was", async () => {
  const p = await filedTicket([BOB]);
  try {
    p.s.startThread = () => Promise.reject(new Error("Bob's threads do not start on their own"));
    await pass(p, BOB.id);
    assert.deepEqual(p.s.notified, [["error", "Couldn't pass o/r#1 to Bob: Bob's threads do not start on their own"]]);
    assert.deepEqual(actionsOf(p), ["Pass to Bob (primary)", "Start thread", "Open in GitHub", "Dismiss (quiet)"]);
    assert.ok(!lastCard(p).some((c) => c.component === "Action" && c.disabled), "nothing is left disabled");
    assert.ok(!("threadId" in (p.s.storage.get(`ws:${DIR}:proposals`) as object[])[0]!));
    // A builder gone from the team since the card was drawn: said, and nothing started.
    p.s.team = [];
    await pass(p, BOB.id);
    assert.equal(p.s.started.length, 1);
    assert.equal(p.s.notified.length, 2);
    assert.deepEqual(actionsOf(p), ["Start thread (primary)", "Add a builder", "Open in GitHub", "Dismiss (quiet)"]);
  } finally {
    p.stop();
  }
});

test("GitLab: nested keys parse, path keys look on GitHub and GitLab, and issues map from the REST answers", async () => {
  const p = plugin();
  try {
    const GL = "gitlab:7";
    p.s.secrets.set("cs_integrations", JSON.stringify([
      { provider: "github", externalId: "42", label: "octo", connectedAt: "2026-01-01T00:00:00.000Z" },
      { provider: "gitlab", externalId: "7", label: "tanuki", connectedAt: "2026-01-02T00:00:00.000Z" },
    ]));
    p.s.secrets.set(`cs_integration_${GL}`, JSON.stringify({ accessToken: "t", refreshToken: null, expiresAt: null, scope: null }));
    // Startup read the connections already: read them again with GitLab's.
    p.run("T.loaded = null");
    const json = <T>(code: string): T => JSON.parse(p.run<string>(`JSON.stringify(${code})`)) as T;

    assert.deepEqual(json("gitlabKey('grp/sub/proj#12')"), ["grp/sub/proj", 12]);
    assert.equal(json("gitlabKey('proj#1')"), null);
    assert.equal(json("gitlabKey('grp/../proj#1')"), null);
    assert.equal(json("normalizeIssueKey(' Grp/Sub/Proj#4 ')"), "grp/sub/proj#4");
    assert.equal(json("remotePath('git@gitlab.com:Grp/Sub/proj.git')"), "grp/sub/proj");
    assert.equal(json("remotePath('https://gitlab.com/grp/sub/proj/')"), "grp/sub/proj");

    // GitLab's own answers, by URL.
    p.run(`cs.http.fetch = async (url) => {
      const json = (v) => ({ status: 200, headers: {}, body: JSON.stringify(v) });
      const node = { references: { full: "grp/sub/proj#3" }, title: "Nested", web_url: "https://gitlab.com/grp/sub/proj/-/issues/3", updated_at: "2026-12-01T10:00:00Z", state: "opened", description: "Blocked by #2", labels: [{ name: "bug", color: "#FF0000" }] };
      if (url.includes("/notes")) return json([{ body: "closed", system: true, created_at: "2026-12-01T11:00:00Z" }, { body: "hi", author: { username: "ada" }, created_at: "2026-12-01T10:00:00Z" }]);
      if (url.startsWith("https://gitlab.com/api/v4/issues?")) return json([node, { title: "no reference" }]);
      if (url.startsWith("https://gitlab.com/api/v4/projects/grp%2Fsub%2Fproj/issues/3")) return json({ ...node, labels: ["bug"], assignees: [{ username: "ada" }] });
      return { status: 404, headers: {}, body: "" };
    }`);
    const [one, ...rest] = await p.run<Promise<Record<string, unknown>[]>>("GitLab.assigned('t', 'gitlab:7')").then((l) => JSON.parse(JSON.stringify(l)));
    assert.equal(rest.length, 0, "a malformed node is dropped");
    assert.deepEqual(
      { id: one!.id, team: one!.teamId, ws: one!.workspace, state: one!.stateName, colors: one!.labelColors, blocked: one!.blockedBy },
      { id: "grp/sub/proj#3", team: "grp/sub/proj", ws: "grp", state: "Open", colors: { bug: "#ff0000" }, blocked: ["grp/sub/proj#2"] },
    );
    const detail = await p.run<Promise<unknown>>("GitLab.detail('t', 'grp/sub/proj#3', null)").then((d) => JSON.parse(JSON.stringify(d)));
    assert.deepEqual(detail.comments.map((c: { body: string }) => c.body), ["hi"], "system notes are dropped");
    assert.equal(detail.assignee, "ada");

    // Routing: a two-segment key is asked of both; a nested one only of GitLab.
    p.run(`globalThis.__on = { github: new Set(), gitlab: new Set() };
      GitHub.issue = async (_t, key, id) => (githubKey(key) && __on.github.has(key) ? { provider: "github", connectionId: id, id: key, key, title: "gh", url: "https://github.com/x", updatedAt: "2026-12-01T10:00:00.000Z" } : null);
      GitLab.issue = async (_t, key, id) => (__on.gitlab.has(key) ? { provider: "gitlab", connectionId: id, id: key, key, title: "gl", url: "https://gitlab.com/x", updatedAt: "2026-12-01T10:00:00.000Z" } : null);`);
    const find = (key: string) => p.run<Promise<{ status?: string; connectionId?: string }>>(`findTicket(${JSON.stringify(DIR)}, ${JSON.stringify(key)})`).then((r) => JSON.parse(JSON.stringify(r)));
    p.run(`__on.gitlab.add("o/r#1")`);
    assert.equal((await find("o/r#1")).connectionId, GL);
    p.run(`__on.github.add("o/r#1")`);
    assert.equal((await find("o/r#1")).status, "ambiguous");
    p.run(`__on.github.add("g/s/p#2"); __on.gitlab.add("g/s/p#2")`);
    assert.equal((await find("g/s/p#2")).connectionId, GL, "GitHub has no nested keys, so only GitLab answers");
  } finally {
    p.stop();
  }
});
