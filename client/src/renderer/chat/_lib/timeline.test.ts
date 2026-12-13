import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChatMessage } from "../../../engine/wire.ts";
import { buildItems, foldTurns, liveActivity, TimelineCache, turnStartedAt, waitingOn, type FoldState, type TimelineItem } from "./timeline.ts";

let seq = 0;
const m = (kind: ChatMessage["kind"], more: Partial<ChatMessage> = {}): ChatMessage => {
  seq++;
  return { id: `m${seq}`, seq, kind, text: `${kind} ${seq}`, at: seq * 1000, ...more };
};
const tool = (name: string, more: Partial<ChatMessage> = {}) => m("tool", { tool: name, detail: "src/a.ts", resolvedAt: seq * 1000 + 500, ...more });

/** A turn of every shape the folds care about: thoughts, routine steps, an edit, a sub-agent, an error, the reply. */
function turn(n: number): ChatMessage[] {
  const out = [m("user")];
  if (n % 2) out.push(m("thinking"));
  out.push(tool("Read"), tool("Grep"));
  if (n % 3 === 0) out.push(tool("Edit"));
  if (n % 4 === 0) out.push(tool("Task"), tool("Task"));
  if (n % 5 === 0) out.push(m("error", { text: "a hiccup" }));
  out.push(tool("Bash"), m("assistant"));
  return out;
}

const NONE: FoldState = { open: new Set(), routine: new Set() };

/** What the timeline drew before the cache: both passes over the whole chat. */
const whole = (messages: ChatMessage[], working: boolean, folds: FoldState | null) => {
  const built = buildItems(messages, working);
  return folds ? foldTurns(built, working, folds) : built;
};

test("a turn at a time, cached, draws what the whole chat built and folded at once draws", () => {
  const cache = new TimelineCache();
  let messages = Array.from({ length: 12 }, (_, n) => turn(n)).flat();
  const check = (working: boolean, folds: FoldState | null) => assert.deepEqual(cache.items(messages, working, folds), whole(messages, working, folds));

  check(false, NONE);
  check(false, null);
  // A turn starts and streams: a thought, a step that runs, its result, the reply growing.
  messages = [...messages, m("user"), m("thinking")];
  check(true, NONE);
  const running = tool("Bash", { resolvedAt: undefined });
  messages = [...messages, running];
  check(true, NONE);
  messages = [...messages.slice(0, -1), { ...running, resolvedAt: running.at + 10 }, m("assistant", { text: "Wor" })];
  check(true, NONE);
  const reply = messages.at(-1)!;
  messages = [...messages.slice(0, -1), { ...reply, text: "Working on it" }];
  check(true, NONE);
  // It ends; an older page comes above; folds open and routine steps show.
  check(false, NONE);
  messages = [...turn(20), ...turn(21), ...messages];
  check(false, NONE);
  const runKey = (folds: TimelineItem[]) => folds.find((item) => item.type === "fold")!.turn;
  const first = runKey(cache.items(messages, false, NONE));
  check(false, { open: new Set([first]), routine: new Set() });
  check(false, { open: new Set([first]), routine: new Set([first]) });
  const last = cache.items(messages, true, NONE).findLast((item) => item.type === "fold")! as { turn: string };
  check(true, { open: new Set([last.turn]), routine: new Set() });
  // A chat that starts mid-turn, as a page cut there does.
  messages = messages.slice(3);
  check(false, NONE);
  check(true, NONE);
});

test("a push draws the newest turn again and leaves every other turn's items as they were", () => {
  const cache = new TimelineCache();
  const messages = Array.from({ length: 8 }, (_, n) => turn(n)).flat();
  const before = cache.items(messages, true, NONE);
  const last = messages.at(-1)!;
  const after = cache.items([...messages.slice(0, -1), { ...last, text: "more" }], true, NONE);
  const newest = before.findLastIndex((item) => item.type === "message" && item.message.kind === "user");
  for (let i = 0; i < newest; i++) assert.equal(after[i], before[i]);
  assert.notEqual(after.at(-1), before.at(-1));
});

test("as a turn streams, nothing shown is folded away, and each run of steps is one shut row from its first step", () => {
  const stream = [m("user"), tool("Read"), m("assistant", { text: "Now the edit." }), tool("Edit"), tool("Bash"), m("assistant", { text: "Done." })];
  let seen: string[] = [];
  for (let n = 1; n <= stream.length; n++) {
    const working = n < stream.length;
    const items = new TimelineCache().items(stream.slice(0, n), working, NONE);
    const ids = items.map((item) => item.id);
    // What was on screen is still on screen, where it was.
    assert.deepEqual(ids.slice(0, seen.length), seen);
    seen = ids;
    // No step outside a fold: every run of them is behind its row, shut.
    assert.ok(items.every((item) => item.type !== "cluster" && item.type !== "step"));
    assert.ok(items.every((item) => item.type !== "fold" || !item.open));
  }
  // Two runs, each with its own row, the commentary between them in sight.
  assert.deepEqual(
    seen.map((id) => (id.startsWith("fold:") ? "fold" : stream.find((x) => x.id === id)!.kind)),
    ["user", "fold", "assistant", "fold", "assistant"],
  );
});

test("a fold opened while its turn runs stays open when the turn ends", () => {
  const live = [m("user"), tool("Read"), tool("Edit", { resolvedAt: undefined })];
  const cache = new TimelineCache();
  const key = (cache.items(live, true, NONE).find((item) => item.type === "fold") as { turn: string }).turn;
  const open: FoldState = { open: new Set([key]), routine: new Set() };
  const running = cache.items(live, true, open).find((item) => item.type === "fold")!;
  const done = cache.items([...live.slice(0, -1), { ...live[2]!, resolvedAt: live[2]!.at + 5 }, m("assistant")], false, open).find((item) => item.type === "fold")!;
  assert.ok(running.type === "fold" && running.open && running.live);
  assert.ok(done.type === "fold" && done.open && !done.live);
});

test("what the operator brought in, and a fork's first line, start no turn", () => {
  const brought = m("relay", { brought: { kind: "side", id: "sc-1", title: "Which cache?" } });
  const marker = m("relay", { forkedFrom: { kind: "fork", threadId: "t-1", title: "Fix the cache" } });
  const asked = m("user");
  const messages = [m("user"), m("assistant"), brought, marker, asked, tool("Read")];
  assert.equal(turnStartedAt(messages.slice(0, 4)), messages[0]!.at);
  assert.equal(turnStartedAt(messages), asked.at);
  // Both stay in sight in the turn they follow, as a relay from another agent would not.
  const cache = new TimelineCache();
  assert.deepEqual(
    cache.items(messages, true, NONE).map((item) => (item.type === "message" ? item.message.id : item.type)),
    [messages[0]!.id, messages[1]!.id, brought.id, marker.id, asked.id, "fold"],
  );
  assert.equal(turnStartedAt([m("user"), m("relay")]), seq * 1000);
});

/** What the items draw, a word each: a message's kind, a step's tool, a cluster's tools in brackets, a row and its count. */
const drawn = (items: TimelineItem[]): string[] =>
  items.map((item) => {
    switch (item.type) {
      case "message":
        return item.message.kind;
      case "step":
        return item.message.tool ?? item.message.kind;
      case "cluster":
        return `[${item.steps.map((s) => s.tool).join(" ")}]`;
      case "subAgents":
        return `agents:${item.steps.length}`;
      case "fold":
        return `${item.hidden ? "hidden" : "fold"}:${item.steps}`;
      case "switch":
        return "switch";
      default:
        return `routine:${item.count}`;
    }
  });

const failed = { resultIsError: true };
const unresolved = { resolvedAt: undefined };

/** A finished turn of two runs with words between them: one step failed in each, a thought led into the reply. */
const mixed = () => [
  m("user"),
  tool("Read"),
  tool("Grep", failed),
  tool("Bash"),
  m("assistant", { text: "Now the edit." }),
  tool("Edit"),
  tool("Edit", failed),
  m("thinking"),
  m("assistant", { text: "Done." }),
];

test("each mode draws a mixed turn its own way", () => {
  const turn = mixed();
  const cache = new TimelineCache();
  assert.deepEqual(drawn(cache.items(turn, false, null)), ["user", "[Read Grep Bash]", "assistant", "Edit", "Edit", "thinking", "assistant"]);
  assert.deepEqual(drawn(cache.items(turn, false, NONE, "collapsed")), ["user", "fold:3", "assistant", "fold:2", "assistant"]);
  // The failed steps stay, each run's row counting the rest; the thought goes with them.
  assert.deepEqual(drawn(cache.items(turn, false, NONE, "hideSuccessful")), ["user", "hidden:2", "[Grep]", "assistant", "hidden:1", "Edit", "assistant"]);
  // What was asked, one row for the work where it began, and the last thing said where the agent first spoke.
  assert.deepEqual(drawn(cache.items(turn, false, NONE, "quiet")), ["user", "fold:5", "assistant"]);
  assert.equal((cache.items(turn, false, NONE, "quiet").at(-1) as { message: ChatMessage }).message.text, "Done.");
  // Every mode through the cache is what the two passes over the whole chat draw.
  for (const mode of ["collapsed", "hideSuccessful", "quiet"] as const) assert.deepEqual(cache.items(turn, false, NONE, mode), foldTurns(buildItems(turn, false), false, NONE, mode));
});

test("a hidden-count row opens on every step of its run, the failed one where it happened", () => {
  const turn = mixed();
  const key = turn[1]!.id;
  const open = (routine: boolean): FoldState => ({ open: new Set([key]), routine: new Set(routine ? [key] : []) });
  // The read that worked waits behind the routine row; the search that failed does not.
  assert.deepEqual(drawn(new TimelineCache().items(turn, false, open(false), "hideSuccessful")).slice(0, 4), ["user", "hidden:2", "routine:1", "[Grep Bash]"]);
  assert.deepEqual(drawn(new TimelineCache().items(turn, false, open(true), "hideSuccessful")).slice(0, 4), ["user", "hidden:2", "routine:1", "[Read Grep Bash]"]);
});

test("a running step is the row's live words, not a row of its own, and a step that fails comes into sight", () => {
  const cache = new TimelineCache();
  const start = [m("user"), tool("Read")];
  const bash = tool("Bash", unresolved);
  const draw = (messages: ChatMessage[], working: boolean, mode: "hideSuccessful" | "quiet") => drawn(cache.items(messages, working, NONE, mode));

  assert.deepEqual(draw([...start, bash], true, "hideSuccessful"), ["user", "hidden:2"]);
  assert.deepEqual(draw([...start, bash], true, "quiet"), ["user", "fold:2"]);
  const passed = { ...bash, resolvedAt: bash.at + 10 };
  assert.deepEqual(draw([...start, passed], true, "hideSuccessful"), ["user", "hidden:2"]);
  assert.deepEqual(draw([...start, passed], true, "quiet"), ["user", "fold:2"]);
  // The result is corrected to a failure: it is read again on this push, and comes into sight.
  assert.deepEqual(draw([...start, { ...passed, ...failed }], true, "hideSuccessful"), ["user", "hidden:1", "[Bash]"]);
  assert.deepEqual(draw([...start, bash], false, "hideSuccessful"), ["user", "hidden:2"]);
  // A run whose steps all failed keeps its row: it was there from the first step.
  assert.deepEqual(draw([m("user"), tool("Bash", failed)], false, "hideSuccessful"), ["user", "hidden:0", "[Bash]"]);
  assert.deepEqual(draw([m("user"), tool("Bash", failed), tool("Edit", unresolved)], true, "hideSuccessful"), ["user", "hidden:1", "[Bash]"]);
});

test("collapsed folds a running command in from its first push, and the row reads it", () => {
  const cache = new TimelineCache();
  const start = [m("user"), tool("Read"), tool("Grep")];
  const bash = tool("Bash", { resolvedAt: undefined, detail: "npm test" });
  const draw = (messages: ChatMessage[], working: boolean) => drawn(cache.items(messages, working, NONE, "collapsed"));

  assert.deepEqual(draw([...start, bash], true), ["user", "fold:3"]);
  assert.deepEqual(draw([m("user"), bash], true), ["user", "fold:1"]);
  assert.deepEqual(draw([...start, { ...bash, resolvedAt: bash.at + 10 }], true), ["user", "fold:3"]);
  assert.deepEqual(draw([...start, bash], false), ["user", "fold:3"]);
  // The live row is the one the turn works on in, and it reads what runs.
  const fold = cache.items([...start, bash], true, NONE).find((item) => item.type === "fold")!;
  assert.ok(fold.type === "fold" && fold.live);
  assert.deepEqual(liveActivity([...start, bash], true), { kind: "step", step: bash });
  assert.equal(liveActivity([...start, bash], false), undefined);
});

test("live reasoning is the row's words, and shows as a block only once the answer it led into starts", () => {
  const think = m("thinking", { text: "Maybe the cache." });
  const start = [m("user"), tool("Read")];
  // Streaming: not a row in any mode, the row reads it.
  for (const mode of ["collapsed", "hideSuccessful", "quiet"] as const) assert.ok(!drawn(new TimelineCache().items([...start, think], true, NONE, mode)).includes("thinking"));
  assert.ok(!drawn(new TimelineCache().items([...start, think], true, null)).includes("thinking"));
  assert.deepEqual(liveActivity([...start, think], true), { kind: "thinking" });
  // It led into more work: still nothing to take away.
  assert.ok(!drawn(new TimelineCache().items([...start, think, tool("Grep")], true, null)).includes("thinking"));
  // It led into the answer: it comes in above it.
  assert.deepEqual(drawn(new TimelineCache().items([...start, think, m("assistant")], true, null)), ["user", "[Read]", "thinking", "assistant"]);
  // Thinking that ends a turn as its last words never showed, so it does not show after.
  assert.ok(!drawn(new TimelineCache().items([...start, m("assistant"), think], false, null)).includes("thinking"));
});

test("an error shown before the turn made anything stays when the turn goes on", () => {
  const hiccup = m("error", { text: "a hiccup" });
  const before = [m("user"), hiccup];
  assert.deepEqual(drawn(buildItems(before, true)), ["user", "error"]);
  assert.deepEqual(drawn(buildItems([...before, tool("Read"), m("assistant")], false)), ["user", "error", "[Read]", "assistant"]);
  // One that comes after the turn made something goes to the agent with its next turn, as before.
  assert.deepEqual(drawn(buildItems([m("user"), tool("Read"), m("error"), m("assistant")], false)), ["user", "[Read]", "assistant"]);
});

/** Every kind of live turn the chat streams, push by push: each snapshot the messages as the engine sends them. */
function liveTurn(): ChatMessage[][] {
  const snaps: ChatMessage[][] = [];
  let messages: ChatMessage[] = [m("user"), m("assistant"), m("user")];
  const push = (message: ChatMessage) => {
    messages = [...messages, message];
    snaps.push(messages);
    return message;
  };
  const update = (message: ChatMessage, more: Partial<ChatMessage>) => {
    const next = { ...messages.find((x) => x.id === message.id)!, ...more };
    messages = messages.map((x) => (x.id === message.id ? next : x));
    snaps.push(messages);
    return next;
  };
  const run = (name: string, more: Partial<ChatMessage> = {}, after: Partial<ChatMessage> = {}) => {
    const step = push(tool(name, { resolvedAt: undefined, ...more }));
    return () => update(step, { resolvedAt: step.at + 10, ...after });
  };
  snaps.push(messages);
  push(m("error", { text: "a hiccup" }));
  const think = push(m("thinking", { text: "Let" }));
  update(think, { text: "Let me look." });
  run("Read")();
  push(m("thinking"));
  run("Bash", { detail: "npm test" }, { resultIsError: true })();
  const said = push(m("assistant", { text: "The" }));
  update(said, { text: "The test fails; asking." });
  run("mcp__commandslate-mcp__ask_operator")();
  const one = run("Task");
  const two = run("Task");
  one();
  two();
  run("Grep")();
  const edit = run("Edit");
  push(m("error", { text: "a later hiccup" }));
  edit();
  push(m("thinking"));
  run("mcp__commandslate-mcp__show_in_chat", {}, { shown: { title: "Notes", path: "notes.md" } })();
  run("Bash", { detail: "npm test" })();
  const done = push(m("assistant", { text: "Fixed" }));
  update(done, { text: "Fixed it." });
  push(m("thinking", { text: "That should do." }));
  return snaps;
}

test("THE RULE: as a turn streams, in every mode, what was shown stays shown, in the order it was", () => {
  const snaps = liveTurn();
  for (const mode of ["expanded", "collapsed", "hideSuccessful", "quiet"] as const) {
    const cache = new TimelineCache();
    let seen: string[] = [];
    const draw = (messages: ChatMessage[], working: boolean) => {
      const ids = cache.items(messages, working, mode === "expanded" ? null : NONE, mode === "expanded" ? undefined : mode).map((item) => item.id);
      // Every id shown before is shown now, in the same order: only new rows come.
      const kept = ids.filter((id) => seen.includes(id));
      assert.deepEqual(kept, seen, `${mode}: a row went at push ${snaps.indexOf(messages)}`);
      seen = ids;
    };
    for (const messages of snaps) draw(messages, true);
    draw(snaps.at(-1)!, false);
  }
});

test("the live fold row is the newest, and the turn's question, failure and sub-agents stay in sight", () => {
  const last = liveTurn().at(-1)!;
  const done = drawn(new TimelineCache().items(last, false, NONE, "hideSuccessful"));
  assert.ok(done.includes("mcp__commandslate-mcp__ask_operator"));
  assert.ok(done.includes("agents:2"));
  assert.ok(done.includes("error"));
  assert.ok(done.some((d) => d === "[Bash]" || d === "[Read Bash]"));
});

test("the live turn waits on its trailing step that still runs, but not on a sub-agent or a question", () => {
  const bash = tool("Bash", unresolved);
  const shot = tool("mcp__commandslate-mcp__browser_read", unresolved);
  assert.equal(waitingOn([m("user"), tool("Read"), bash], true), bash);
  assert.equal(waitingOn([m("user"), tool("Read"), bash], false), undefined);
  assert.equal(waitingOn([m("user"), shot], true), shot);
  // Side by side: the one still running, though another came back after it.
  assert.equal(waitingOn([m("user"), bash, tool("Read")], true), bash);
  // The agent wrote after it, or everything came back: it is making tokens.
  assert.equal(waitingOn([m("user"), bash, m("assistant")], true), undefined);
  assert.equal(waitingOn([m("user"), tool("Bash")], true), undefined);
  assert.equal(waitingOn([m("user"), tool("Task", unresolved)], true), undefined);
  assert.equal(waitingOn([m("user"), tool("mcp__commandslate-mcp__ask_operator", unresolved)], true), undefined);
  assert.equal(waitingOn([m("user")], true), undefined);
});

test("quiet shows the live turn's latest words, and keeps what asks for the operator", () => {
  const quiet = (messages: ChatMessage[], working: boolean) => drawn(new TimelineCache().items(messages, working, NONE, "quiet"));
  const said = (messages: ChatMessage[], working: boolean) =>
    new TimelineCache().items(messages, working, NONE, "quiet").flatMap((item) => (item.type === "message" && item.message.kind === "assistant" ? [item.message.text] : []));

  const stream = [m("user"), m("assistant", { text: "Looking." }), tool("Read"), m("thinking"), m("assistant", { text: "Found it." }), tool("Bash")];
  assert.deepEqual(said(stream.slice(0, 2), true), ["Looking."]);
  assert.deepEqual(said(stream.slice(0, 3), true), ["Looking."]);
  assert.deepEqual(said(stream.slice(0, 5), true), ["Found it."]);
  // The newer words take the older ones' row, where the agent first spoke: the same id.
  const row = (n: number) => new TimelineCache().items(stream.slice(0, n), true, NONE, "quiet").find((item) => item.type === "message" && item.message.kind === "assistant")!.id;
  assert.equal(row(5), row(2));
  // A step after the reply does not take the reply away.
  assert.deepEqual(quiet(stream, false), ["user", "assistant", "fold:2"]);

  // A question, asked or answered, a fatal error and a published file stay; a sub-agent is counted on the work's row.
  const ask = "mcp__commandslate-mcp__ask_operator";
  assert.deepEqual(quiet([m("user"), tool("Read"), tool(ask, unresolved)], true), ["user", "fold:1", ask]);
  assert.deepEqual(quiet([m("user"), tool("Read"), tool(ask), m("assistant")], false), ["user", "fold:1", ask, "assistant"]);
  assert.deepEqual(quiet([m("user"), tool("Read"), m("error", { fatal: true })], false), ["user", "fold:1", "error"]);
  assert.deepEqual(quiet([m("user"), tool("show", { shown: { title: "Notes", path: "notes.md" } }), m("assistant")], false), ["user", "show", "assistant"]);
  assert.deepEqual(quiet([m("user"), tool("Task", unresolved)], true), ["user", "fold:1"]);
  assert.deepEqual(quiet([m("user"), tool("Task"), m("assistant")], false), ["user", "fold:1", "assistant"]);
  // Opened, the work's row shows the work in its place.
  const turn = [m("user"), tool("Read"), m("assistant"), tool("Bash")];
  assert.deepEqual(drawn(new TimelineCache().items(turn, false, { open: new Set([turn[1]!.id]), routine: new Set() }, "quiet")), ["user", "fold:2", "[Read]", "assistant", "[Bash]"]);
});
