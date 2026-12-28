import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { CHANNEL } from "../../shared/bridge.ts";
import { PHONE_VERBS } from "../../shared/phone.ts";
import { createRequest, engineRequest, MAX_REPLY, phoneAct, repoLink, whyNot } from "./policy.ts";

const DIR = "/data/workspaces/a";
const made = (body: unknown) => {
  const act = phoneAct(body);
  return act && (act.verb === "start" ? createRequest(act, DIR) : act.verb === "projectNew" || act.verb === "movePlan" || act.verb === "moveThread" || act.verb === "moveCancel" || act.verb === "photo" || act.verb === "tune" || act.verb === "shown" || act.verb === "confirm" || act.verb === "runs" || act.verb === "preview" || act.verb === "git" || act.verb === "gitDo" || act.verb === "mergeBase" || act.verb === "repos" || act.verb === "repoSet" ||act.verb === "files" || act.verb === "file" || act.verb === "fileSave" || act.verb === "checks" || act.verb === "prs" || act.verb === "sides" || act.verb === "sideAsk" || act.verb === "terms" || act.verb === "term" || act.verb === "termType" || act.verb === "termOpen" || act.verb === "termEnd" || act.verb === "retitle" || act.verb === "prefs" || act.verb === "prefSet" || act.verb === "archived" || act.verb === "restore" || act.verb === "pin" || act.verb === "search" || act.verb === "usage" || act.verb === "team" || act.verb === "mate" || act.verb === "mateSay" || act.verb === "mateStop" || act.verb === "mateForm" || act.verb === "mateSave" || act.verb === "mateRemove" || act.verb === "snooze" || act.verb === "tidy" || act.verb === "groups" || act.verb === "group" || act.verb === "insights" || act.verb === "mateTune" || act.verb === "mateClear" || act.verb === "accounts" || act.verb === "account" || act.verb === "stash" || act.verb === "stashKeep" || act.verb === "stashDrop" || act.verb === "mateApprove" || act.verb === "mateProposal" || act.verb === "mateHome" || act.verb === "mateAuto" || act.verb === "mateMemory" || act.verb === "mateMemorySave" || act.verb === "mateRefused" || act.verb === "mateShown" || act.verb === "mateAccounts" || act.verb === "mateAccount" || act.verb === "mateAccess" || act.verb === "mateAutoSave" || act.verb === "mateAutoRemove" ? null : engineRequest(act, DIR));
};

test("each allowed ask becomes one engine request, built from its checked values", () => {
  const at = { workspaceDir: DIR, threadId: "t-1" };
  assert.deepEqual(made({ verb: "reply", thread: "t-1", text: "  go on \n" }), { type: "queueTurn", ...at, text: "go on" });
  assert.deepEqual(made({ verb: "stopTurn", thread: "t-1" }), { type: "stopThread", ...at });
  assert.deepEqual(made({ verb: "approve", thread: "t-1", requestId: "r", allow: true }), { type: "answerApproval", ...at, requestId: "r", allow: true });
  assert.deepEqual(made({ verb: "approve", thread: "t-1", requestId: "r", allow: false }), { type: "answerApproval", ...at, requestId: "r", allow: false });
  assert.deepEqual(made({ verb: "answer", thread: "t-1", requestId: "q", dismissed: true }), { type: "answerQuestion", ...at, requestId: "q", dismissed: true });
  assert.deepEqual(made({ verb: "answer", thread: "t-1", requestId: "q", selected: ["A"], freeText: " and B " }), { type: "answerQuestion", ...at, requestId: "q", selected: ["A"], freeText: "and B" });
  assert.deepEqual(made({ verb: "earlier", thread: "t-1", before: "m-9" }), { type: "readThreadChat", ...at, turns: 8, before: "m-9" });
});

test("a new thread is a plain chat on the computer's defaults: a phone names its project, its words and an agent, no more", () => {
  assert.deepEqual(phoneAct({ verb: "start", project: "p-1", text: "  fix the build \n now" }), { verb: "start", project: "p-1", text: "fix the build \n now" });
  assert.deepEqual(made({ verb: "start", project: "p-1", text: "fix the build\nnow" }), { type: "createThread", workspaceDir: DIR, title: "fix the build", provisionalTitle: true });
  assert.deepEqual(made({ verb: "start", project: "p-1", text: "hi", agent: "codex" }), { type: "createThread", workspaceDir: DIR, title: "hi", provisionalTitle: true, provider: "codex" });
  for (const agent of ["", 7, ["codex"], { id: "codex" }]) assert.equal(phoneAct({ verb: "start", project: "p-1", text: "hi", agent }), null, JSON.stringify(agent));
  const long = made({ verb: "start", project: "p-1", text: "x".repeat(500) }) as { title: string };
  assert.equal(long.title.length, 80);
  for (const extra of ["provider", "folders", "branch", "coordinator", "newSpace", "plugin", "title", "thread"]) assert.equal(phoneAct({ verb: "start", project: "p-1", text: "hi", [extra]: "x" }), null, extra);
  for (const body of [{ verb: "start", text: "hi" }, { verb: "start", project: "", text: "hi" }, { verb: "start", project: "p-1" }, { verb: "start", project: "p-1", text: "  " }, { verb: "start", project: ["p-1"], text: "hi" }, { verb: "start", project: "p-1", text: "/model opus" }])
    assert.equal(phoneAct(body), null, JSON.stringify(body));
});

test("a move names a thread, a computer the list gave and what to do with its turn; never how the work travels", () => {
  const digest = "0123456789abcdef0123456789abcdef";
  const move = { verb: "moveThread", thread: "t-1", environment: digest };
  for (const act of [move, { ...move, environment: "local" }, { ...move, when: "stop" }, { ...move, when: "wait" }, { verb: "movePlan", thread: "t-1" }, { verb: "moveCancel", thread: "t-1" }]) assert.deepEqual(phoneAct(act), act);
  assert.equal(phoneAct({ verb: "moveThread", thread: "t-1" }), null);
  for (const environment of ["", null, "env-1a2b3c", "Big Box", [digest]]) assert.equal(phoneAct({ ...move, environment }), null, JSON.stringify(environment));
  for (const when of ["now", true, null, ""]) assert.equal(phoneAct({ ...move, when }), null, JSON.stringify(when));
  for (const extra of ["approve", "force", "moveId", "folders", "branch", "workspaceDir", "computer"]) for (const act of [move, { verb: "movePlan", thread: "t-1" }, { verb: "moveCancel", thread: "t-1" }]) assert.equal(phoneAct({ ...act, [extra]: "x" }), null, extra);
});

test("a new project is a name with words or a link, on a computer the list gave; never a folder or a layout", () => {
  const digest = "0123456789abcdef0123456789abcdef";
  const fresh = { verb: "projectNew", name: "Acme", text: "a recipe site" };
  const clone = { verb: "projectNew", name: "Acme", clone: "https://github.com/acme/app" };
  for (const act of [fresh, { ...fresh, agent: "codex", model: "gpt-5", effort: "high", boost: true }, { ...fresh, environment: digest }, clone, { ...clone, environment: digest }]) assert.deepEqual(phoneAct(act), act);
  assert.deepEqual(phoneAct({ ...fresh, name: "  Acme ", text: " hi\n", environment: "local" }), { ...fresh, text: "hi" });
  for (const body of [{ verb: "projectNew", name: "Acme" }, { ...fresh, clone: clone.clone }, { ...clone, agent: "codex" }, { ...clone, boost: true }, { ...fresh, model: "gpt-5" }, { ...fresh, text: "/permissions" }, { ...fresh, text: " " }, { ...fresh, environment: "env-1" }, { ...fresh, boost: false }]) assert.equal(phoneAct(body), null, JSON.stringify(body));
  for (const name of ["", "  ", 7, null, "a\nb", "a\u0000b", "a\u202eb", "x".repeat(81)]) assert.equal(phoneAct({ ...fresh, name }), null, JSON.stringify(name));
  for (const extra of ["folder", "root", "path", "workspaceDir", "coordinator", "newSpaceLayout", "branch", "repos", "photos"]) for (const act of [fresh, clone]) assert.equal(phoneAct({ ...act, [extra]: "x" }), null, extra);
});

test("a link a phone has cloned is https, ssh or git@host, with nothing secret or local in it", () => {
  for (const link of ["https://github.com/acme/app", "https://gitlab.example.com:8443/group/sub/app.git", "ssh://git@host.example/acme/app.git", "ssh://host:2222/~me/app", "git@github.com:acme/app.git", "git@github.com:app"]) assert.equal(repoLink(link), link);
  assert.equal(repoLink(" HTTPS://github.com/acme/app/ "), "https://github.com/acme/app");
  const bad = [
    "file:///home/me/app", "FILE:///c/app", "/home/me/app", "~/app", "../app", "./app", "C:\\code\\app", "C:/code/app", "\\\\server\\share\\app", "//server/share/app",
    "ext::sh -c touch% /tmp/x", "ext::sh", "fd::17", "http::https://github.com/a/b", "http://github.com/acme/app", "git://github.com/acme/app", "ftp://host/a/b", "javascript:alert(1)",
    "-uhttps://github.com/a/b", "--upload-pack=x", "https://-oProxyCommand=x/a/b", "ssh://-oProxyCommand=x/a/b", "git@-oProxyCommand=x:a/b", "-git@host:a/b", "git@host:-x/b", "https://github.com/acme/-app",
    "https://me:secret@github.com/a/b", "https://token@github.com/a/b", "ssh://git:secret@host/a/b", "git:secret@host:a/b", "https://github.com/a/b?access_token=x", "https://github.com/a/b#x",
    "https://github.com/a/b\nhttps://x", "https://github.com/a/\u0000b", "https://github.com/a b/c", "https://github.com/a/\u202eb", "https://github.com", "https://github.com/", "https:///a/b", "https://github.com/a/..", "https://github.com/../b", "https://github.com/a/.git", "git@host:/etc/x", "git@host:", "acme/app", "", 7, null, ["https://github.com/a/b"], `https://github.com/a/${"x".repeat(500)}`,
  ];
  for (const link of bad) {
    assert.equal(repoLink(link), null, JSON.stringify(link));
    assert.equal(phoneAct({ verb: "projectNew", name: "Acme", clone: link }), null, JSON.stringify(link));
  }
  assert.match(whyNot({ verb: "projectNew", name: "Acme", clone: "https://me:hunter2@h/a/b" })!, /no password or token/);
  assert.doesNotMatch(whyNot({ verb: "projectNew", name: "Acme", clone: "https://me:hunter2@h/a/b" })!, /hunter2/);
  assert.equal(whyNot({ verb: "reply", clone: "x" }), undefined);
});

test("a start names its computer only as the list does: this one, or a digest", () => {
  const start = { verb: "start", project: "p-1", text: "hi" };
  const digest = "0123456789abcdef0123456789abcdef";
  assert.deepEqual(phoneAct({ ...start, environment: digest }), { ...start, environment: digest });
  assert.deepEqual(phoneAct({ ...start, environment: "local" }), start);
  for (const environment of ["", null, 7, "env-1a2b3c", "Big Box", "192.168.1.20", `${digest}0`, digest.toUpperCase(), [digest], { id: digest }]) assert.equal(phoneAct({ ...start, environment }), null, JSON.stringify(environment));
  assert.equal(phoneAct({ verb: "reply", thread: "t", text: "hi", environment: digest }), null, "a thread's computer is the server's to know");
});

test("an allowed ask cannot carry anything its verb does not list", () => {
  const allowed = {
    projectNew: { name: "Acme", text: "hi" },
    movePlan: { verb: "movePlan", thread: "t" },
    moveThread: { verb: "moveThread", thread: "t", environment: "local", when: "wait" },
    moveCancel: { verb: "moveCancel", thread: "t" },
    reply: { thread: "t", text: "hi" },
    stopTurn: { thread: "t" },
    approve: { thread: "t", requestId: "r", allow: true },
    answer: { thread: "t", requestId: "q", selected: ["A"] },
    earlier: { thread: "t", before: "m" },
    start: { project: "p", text: "hi" },
    rename: { thread: "t", title: "New name" },
    archive: { thread: "t" },
    changes: { thread: "t" },
    diff: { thread: "t", turn: "u", repo: "r" },
    unqueue: { thread: "t", queued: "q" },
    sendNow: { thread: "t", queued: "q" },
    photo: { data: "/9j/" },
    tuning: { thread: "t" },
    tune: { thread: "t", model: "opus" },
    shown: { thread: "t", message: "m" },
    confirm: { confirm: "c", approve: true },
    runs: { thread: "t" },
    preview: { thread: "t", run: "r" },
    git: { thread: "t" },
    gitDo: { thread: "t", repo: "r", op: "push" },
    mergeBase: { thread: "t" },
    repos: { thread: "t" },
    repoSet: { thread: "t", repo: "r", on: true },
    checks: { thread: "t" },
    prs: { thread: "t" },
    sides: { thread: "t" },
    sideAsk: { thread: "t", text: "why?" },
    terms: { thread: "t" },
    term: { thread: "t", term: "x" },
    termOpen: { thread: "t" },
    retitle: { thread: "t" },
    prefs: {},
    archived: {},
    restore: { thread: "t" },
    pin: { thread: "t", pinned: true },
    search: { text: "cache" },
    usage: {},
    team: {},
    snooze: { thread: "t", hours: 24 },
    tidy: { thread: "t", tidied: true },
    groups: { thread: "t" },
    group: { thread: "t", group: "g" },
    insights: {},
    mate: { mate: "m" },
    mateSay: { mate: "m", text: "hi" },
    mateStop: { mate: "m" },
    mateForm: {},
    mateSave: { project: "p", name: "Ada", role: "reviewer", hue: 1, agent: "claude", face: { body: "ghost" } },
    mateRemove: { mate: "m" },
    mateTune: { mate: "m", model: "opus" },
    mateClear: { mate: "m" },
    mateAccess: { mate: "m", access: "ask" },
    mateAutoSave: { mate: "m", name: "Morning", prompt: "Review", when: { every: "daily", at: "09:00" } },
    mateAutoRemove: { mate: "m", automation: "a" },
    mateShown: { mate: "m", message: "x" },
    mateAccounts: { mate: "m" },
    mateAccount: { mate: "m", agent: "claude", slot: "0123456789abcdef0123456789abcdef" },
    mateHome: { mate: "m" },
    mateAuto: { mate: "m", automation: "a", run: true },
    mateMemory: { mate: "m" },
    mateMemorySave: { mate: "m", text: "notes" },
    mateRefused: { mate: "m", refused: "r" },
    mateApprove: { mate: "m", requestId: "r", allow: true },
    mateProposal: { mate: "m", proposal: "p", start: true },
    accounts: { thread: "t" },
    account: { thread: "t", agent: "claude", slot: "0123456789abcdef0123456789abcdef" },
    stash: {},
    stashKeep: { text: "later" },
    stashDrop: { stash: "0123456789abcdef0123456789abcdef" },
    prefSet: { pref: "rowFill", value: "card" },
    termEnd: { thread: "t", term: "x" },
    termType: { thread: "t", term: "x", text: "ls" },
    files: { thread: "t", repo: "r" },
    file: { thread: "t", repo: "r", path: "src/a.ts" },
    fileSave: { thread: "t", repo: "r", path: "src/a.ts", text: "x", version: "v" },
  };
  assert.deepEqual(Object.keys(allowed).sort(), [...PHONE_VERBS].sort());
  const extras = ["remember", "always", "level", "accessLevel", "fullAccess", "permissionMode", "model", "effort", "command", "payload", "attachments", "files", "workspaceDir", "threadId", "teammateId", "outsideAgentId", "type", "id", "constructor"];
  for (const [verb, fields] of Object.entries(allowed)) {
    assert.ok(phoneAct({ verb, ...fields }), verb);
    for (const extra of extras) assert.equal(phoneAct({ verb, ...fields, [extra]: true }), null, `${verb} with ${extra}`);
    assert.equal(phoneAct(JSON.parse(`{"__proto__":{"remember":true},"verb":"${verb}"}`)), null);
  }
});

test("a phone tidies a thread and reads what it changed, and names no path", () => {
  const at = { workspaceDir: DIR, threadId: "t-1" };
  assert.deepEqual(made({ verb: "rename", thread: "t-1", title: "  Fix login \n" }), { type: "renameThread", ...at, title: "Fix login" });
  assert.deepEqual(made({ verb: "archive", thread: "t-1" }), { type: "archiveThread", ...at, archived: true });
  assert.deepEqual(made({ verb: "changes", thread: "t-1" }), { type: "threadWork", ...at, read: "turns" });
  assert.deepEqual(made({ verb: "diff", thread: "t-1", turn: "u-2", repo: "app" }), { type: "threadWork", ...at, read: "turnDiff", turn: "u-2", repo: "app" });
  for (const body of [{ verb: "rename", thread: "t", title: "  " }, { verb: "rename", thread: "t", title: "x".repeat(201) }, { verb: "rename", thread: "t" }, { verb: "archive", thread: "t", archived: false }, { verb: "changes", thread: "t", read: "file" }, { verb: "diff", thread: "t", turn: "u" }, { verb: "diff", thread: "t", turn: "u", repo: "r", path: "/etc/passwd" }, { verb: "diff", thread: "t", turn: "u", repo: "r", folder: "x" }])
    assert.equal(phoneAct(body), null, JSON.stringify(body));
});

test("a value of the wrong kind is refused", () => {
  for (const body of [
    null,
    [],
    "reply",
    {},
    { verb: ["reply"], thread: "t", text: "x" },
    { verb: "reply", thread: "", text: "x" },
    { verb: "reply", thread: { id: "t" }, text: "x" },
    { verb: "reply", thread: "t", text: "   " },
    { verb: "reply", thread: "t", text: ["x"] },
    { verb: "reply", thread: "t", text: "x".repeat(MAX_REPLY + 1) },
    { verb: "approve", thread: "t", requestId: "r" },
    { verb: "approve", thread: "t", requestId: "r", allow: "always" },
    { verb: "answer", thread: "t", requestId: "q" },
    { verb: "answer", thread: "t", requestId: "q", dismissed: false },
    { verb: "answer", thread: "t", requestId: "q", dismissed: true, selected: ["A"] },
    { verb: "answer", thread: "t", requestId: "q", selected: [{ label: "A" }] },
  ])
    assert.equal(phoneAct(body), null, JSON.stringify(body)?.slice(0, 80));
});

test("a command that changes the model, access, settings or account stays with the computer", () => {
  for (const text of ["/permissions", "  /model opus", "/clear", "/MODEL opus", "/login", "/add-dir /etc", "/mcp", "/config", "/hooks", "/plugin:permissions", "/allowed-tools Bash", "/", "/ model", "//model"])
    assert.equal(phoneAct({ verb: "reply", thread: "t", text }), null, text);
  assert.ok(phoneAct({ verb: "reply", thread: "t", text: "read /etc/hosts" }));
  assert.deepEqual(phoneAct({ verb: "reply", thread: "t", text: " /compact keep the plan " }), { verb: "reply", thread: "t", text: "/compact keep the plan" });
  assert.ok(phoneAct({ verb: "reply", thread: "t", text: "/code-review" }));
  // A new thread has no chat to offer a command yet.
  assert.equal(phoneAct({ verb: "start", project: "p", text: "/compact" }), null);
});

test("a reply's modes and references are rebuilt, and the queue is reached by id alone", () => {
  const at = { workspaceDir: DIR, threadId: "t-1" };
  assert.deepEqual(made({ verb: "reply", thread: "t-1", text: "hi", research: true, diagram: true }), { type: "queueTurn", ...at, text: "hi", research: true, diagram: true });
  assert.deepEqual(phoneAct({ verb: "reply", thread: "t-1", text: "hi", refs: ["t-2", "t-3"] }), { verb: "reply", thread: "t-1", text: "hi", refs: ["t-2", "t-3"] });
  // The engine is given the references the server looked up, never the phone's own.
  assert.deepEqual(made({ verb: "reply", thread: "t-1", text: "hi", refs: ["t-2"] }), { type: "queueTurn", ...at, text: "hi" });
  for (const body of [{ research: false }, { research: "yes" }, { diagram: 1 }, { refs: [] }, { refs: "t-2" }, { refs: ["t-2", "t-2"] }, { refs: [{ threadId: "t-2" }] }, { refs: Array.from({ length: 9 }, (_, i) => `t-${i}`) }, { threadRefs: [{ threadId: "t-2", title: "x" }] }, { now: true }])
    assert.equal(phoneAct({ verb: "reply", thread: "t-1", text: "hi", ...body }), null, JSON.stringify(body));
  assert.deepEqual(made({ verb: "unqueue", thread: "t-1", queued: "q-1" }), { type: "removeQueuedTurn", ...at, queuedId: "q-1" });
  assert.deepEqual(made({ verb: "sendNow", thread: "t-1", queued: "q-1" }), { type: "sendQueuedTurnNow", ...at, queuedId: "q-1" });
});

test("no engine request, bridge channel or object member is a verb", () => {
  const wire = readFileSync(new URL("../../engine/wire.ts", import.meta.url), "utf8");
  const types = [...wire.matchAll(/^ {2}type: "(\w+)";$/gm)].map((m) => m[1]!);
  assert.ok(types.length > 200, `${types.length} engine types read`);
  for (const verb of [...types, ...Object.keys(CHANNEL), ...Object.values(CHANNEL), "toString", "hasOwnProperty", "__proto__", "constructor"])
    assert.equal(phoneAct({ verb, thread: "t", requestId: "r", allow: true }), null, verb);
});

test("a phone changes only a listed setting, to one of its own values", () => {
  assert.deepEqual(phoneAct({ verb: "prefSet", pref: "rowFill", value: "card" }), { verb: "prefSet", pref: "rowFill", value: "card" });
  assert.deepEqual(phoneAct({ verb: "prefSet", pref: "access", value: "ask", thread: "t-1" }), { verb: "prefSet", pref: "access", value: "ask", thread: "t-1" });
  assert.deepEqual(phoneAct({ verb: "prefSet", pref: "questions", value: false, thread: "t-1" }), { verb: "prefSet", pref: "questions", value: false, thread: "t-1" });
  assert.deepEqual(phoneAct({ verb: "prefSet", pref: "agent", value: null, thread: "t-1" }), { verb: "prefSet", pref: "agent", value: null, thread: "t-1" });
  // A settings key, the engine's own or the workspace's, is never a name a phone can use.
  for (const pref of ["worktreesRoot", "workspacesRoot", "custom_system_prompt", "thread_namer_prompt", "wire_workspace_mcp_servers", "director_approval_mode", "unattended_tool_policy", "threadRowFill", "keyBindings", "loadClaudeAiConnectors", "__proto__", "constructor", "toString"])
    assert.equal(phoneAct({ verb: "prefSet", pref, value: "auto", thread: "t-1" }), null, pref);
  for (const body of [
    { pref: "rowFill", value: "glass" },
    { pref: "rowFill", value: null },
    { pref: "rowFill", value: "card", thread: "t-1" },
    { pref: "rowDensity", value: 2 },
    { pref: "access", value: "full" },
    { pref: "access", value: "auto", thread: "t-1" },
    { pref: "access", value: true, thread: "t-1" },
    { pref: "away", value: "always", thread: "t-1" },
    { pref: "questions", value: "yes", thread: "t-1" },
    { pref: "agent", value: { id: "claude" }, thread: "t-1" },
    { pref: "access", value: "ask", thread: "t-1", workspaceDir: "/x" },
    { pref: "access", value: "ask", thread: "t-1", values: { worktreesRoot: "/x" } },
  ])
    assert.equal(phoneAct({ verb: "prefSet", ...body }), null, JSON.stringify(body));
  assert.equal(phoneAct({ verb: "prefs", values: {} }), null);
});
