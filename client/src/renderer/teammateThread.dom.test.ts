import "./test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Teammate, TeammateProposal, ThreadRecord } from "../engine/wire.ts";
import type { Answer, RequestBody } from "../shared/bridge.ts";
import { spaceRows, threadsByMate, passes, rowId } from "./sidebar/spaceList.ts";
import type { State } from "./store.ts";

// A stand-in engine: it claims and settles proposals, and makes a thread as
// createThread with teammateId does (tmown1), stamped as its teammate's.
// Everything else is refused, which the store records and goes past.
const asked: RequestBody[] = [];
const made: ThreadRecord[] = [];
const ask = (body: RequestBody): Promise<Answer> => {
  asked.push(body);
  if (body.type === "teammateProposal") return Promise.resolve({ ok: true, reply: { type: "ok" } });
  if (body.type === "createThread") {
    const thread = { id: "t-new", title: body.title, createdAt: "2026-12-09" } as ThreadRecord;
    if (body.teammateId) thread.fromTeammate = { id: body.teammateId, name: "Sy" };
    made.push(thread);
    return Promise.resolve({ ok: true, reply: { type: "thread", workspaceDir: body.workspaceDir, thread } });
  }
  return Promise.resolve({ ok: false, reason: "not in this test" });
};
Object.assign(window, {
  commandslate: new Proxy({}, { get: (_, name) => (name === "ask" ? ask : String(name).startsWith("on") ? () => () => {} : () => Promise.resolve(null)) }),
});
const { getState, startTeammateThread } = await import("./store.ts");

const scoper = { id: "mate-s", name: "Sy", role: "scoper", state: "idle" } as Teammate;
const proposal = { id: "p-1", kind: "thread", title: "Scope the export", status: "proposed", repo: "app", branch: "feature/export", brief: "Write the export." } as TeammateProposal;

test("a proposal the developer starts from its card is its teammate's own thread, under its row", async () => {
  Object.assign(getState(), {
    workspaceDir: "/workspaces/acme",
    workspaces: [{ workspaceDir: "/workspaces/acme", folders: ["/src/app"] }],
    team: [scoper],
    status: { state: "ready", capabilities: ["tmown1", "tsetup1"] },
    proposalWork: {},
  } as unknown as Partial<State>);

  await startTeammateThread(scoper.id, proposal);

  const create = asked.find((body) => body.type === "createThread");
  assert.ok(create && create.type === "createThread");
  // Any teammate's claimed proposal may own its thread, a scoper whose threads wait for a yes among them.
  assert.equal(create.teammateId, "mate-s");
  assert.equal(create.proposalId, "p-1");
  const steps = asked.filter((body) => body.type === "teammateProposal").map((body) => body.type === "teammateProposal" && body.action);
  assert.deepEqual(steps, ["claim", "started"], "claimed before createThread, so the engine lets it own the thread");

  const rows = spaceRows(made, [scoper], () => "recent");
  assert.deepEqual(threadsByMate(rows).get("mate-s")?.map((r) => r.thread.id), ["t-new"]);
  assert.deepEqual(rows.filter((r) => passes(r, "all")).map(rowId), [], "not a row of the thread list");
});

test("a builder's proposed thread starts as one plain thread, not a coordinator", async () => {
  const builder = { id: "mate-b", name: "Bo", role: "builder", state: "idle" } as Teammate;
  Object.assign(getState(), { team: [builder], proposalWork: {} } as unknown as Partial<State>);
  asked.length = 0;

  await startTeammateThread(builder.id, { ...proposal, id: "p-2", title: "Build the export" });

  const create = asked.find((body) => body.type === "createThread");
  assert.ok(create && create.type === "createThread");
  assert.equal(create.teammateId, "mate-b");
  assert.ok(!create.coordinator, "the builder opens its pull request itself");
  assert.ok(!create.opensRequest);
});
