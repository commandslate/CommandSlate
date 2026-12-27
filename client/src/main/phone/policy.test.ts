import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { CHANNEL } from "../../shared/bridge.ts";
import { PHONE_VERBS } from "../../shared/phone.ts";
import { createRequest, engineRequest, MAX_REPLY, phoneAct } from "./policy.ts";

const DIR = "/data/workspaces/a";
const made = (body: unknown) => {
  const act = phoneAct(body);
  return act && (act.verb === "start" ? createRequest(act, DIR) : engineRequest(act, DIR));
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

test("a new thread is a plain chat on the computer's defaults: a phone names its project and its words, no more", () => {
  assert.deepEqual(phoneAct({ verb: "start", project: "p-1", text: "  fix the build \n now" }), { verb: "start", project: "p-1", text: "fix the build \n now" });
  assert.deepEqual(made({ verb: "start", project: "p-1", text: "fix the build\nnow" }), { type: "createThread", workspaceDir: DIR, title: "fix the build", provisionalTitle: true });
  const long = made({ verb: "start", project: "p-1", text: "x".repeat(500) }) as { title: string };
  assert.equal(long.title.length, 80);
  for (const extra of ["provider", "repos", "folders", "branch", "coordinator", "newSpace", "plugin", "title", "thread"]) assert.equal(phoneAct({ verb: "start", project: "p-1", text: "hi", [extra]: "x" }), null, extra);
  for (const body of [{ verb: "start", text: "hi" }, { verb: "start", project: "", text: "hi" }, { verb: "start", project: "p-1" }, { verb: "start", project: "p-1", text: "  " }, { verb: "start", project: ["p-1"], text: "hi" }, { verb: "start", project: "p-1", text: "/model opus" }])
    assert.equal(phoneAct(body), null, JSON.stringify(body));
});

test("an allowed ask cannot carry anything its verb does not list", () => {
  const allowed = {
    reply: { thread: "t", text: "hi" },
    stopTurn: { thread: "t" },
    approve: { thread: "t", requestId: "r", allow: true },
    answer: { thread: "t", requestId: "q", selected: ["A"] },
    earlier: { thread: "t", before: "m" },
    start: { project: "p", text: "hi" },
  };
  assert.deepEqual(Object.keys(allowed).sort(), [...PHONE_VERBS].sort());
  const extras = ["remember", "always", "level", "accessLevel", "fullAccess", "permissionMode", "model", "effort", "command", "payload", "attachments", "files", "workspaceDir", "threadId", "teammateId", "outsideAgentId", "type", "id", "constructor"];
  for (const [verb, fields] of Object.entries(allowed)) {
    assert.ok(phoneAct({ verb, ...fields }), verb);
    for (const extra of extras) assert.equal(phoneAct({ verb, ...fields, [extra]: true }), null, `${verb} with ${extra}`);
    assert.equal(phoneAct(JSON.parse(`{"__proto__":{"remember":true},"verb":"${verb}"}`)), null);
  }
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

test("a slash command stays with the computer: some change the model, settings or permissions", () => {
  for (const text of ["/permissions", "  /model opus", "/clear"]) assert.equal(phoneAct({ verb: "reply", thread: "t", text }), null);
  assert.ok(phoneAct({ verb: "reply", thread: "t", text: "read /etc/hosts" }));
});

test("no engine request, bridge channel or object member is a verb", () => {
  const wire = readFileSync(new URL("../../engine/wire.ts", import.meta.url), "utf8");
  const types = [...wire.matchAll(/^ {2}type: "(\w+)";$/gm)].map((m) => m[1]!);
  assert.ok(types.length > 200, `${types.length} engine types read`);
  for (const verb of [...types, ...Object.keys(CHANNEL), ...Object.values(CHANNEL), "toString", "hasOwnProperty", "__proto__", "constructor"])
    assert.equal(phoneAct({ verb, thread: "t", requestId: "r", allow: true }), null, verb);
});
