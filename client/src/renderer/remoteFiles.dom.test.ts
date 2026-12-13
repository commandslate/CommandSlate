import "./test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Answer, HostFileTarget, RequestBody } from "../shared/bridge.ts";
import type { State } from "./store.ts";

// A stand-in for a paired host that takes files (files1): what is sent to
// it lands under its own paths, and its checkout files are read and written
// by getFile and putFile.
const LOCAL_SPACE = "/Users/me/workspaces/acme";
const HOST_SPACE = "/home/me/workspaces/acme-1";
const asked: { body: RequestBody; env: string | undefined }[] = [];
const sent: { env: string; local: string; target: HostFileTarget }[] = [];
const hostFiles = new Map<string, Uint8Array>();
let sendFails = false;

const ask = (body: RequestBody, env?: string): Promise<Answer> => {
  asked.push({ body, env });
  const b = body as unknown as Record<string, string>;
  if (body.type === "getFile") {
    const file = hostFiles.get(`${b.repo}/${b.path}`);
    if (!file) return Promise.resolve({ ok: false, reason: "no such file in the checkout" });
    return Promise.resolve({ ok: true, reply: { type: "fileData", size: file.length, offset: 0, data: Buffer.from(file).toString("base64") } } as Answer);
  }
  if (body.type === "putFile") {
    hostFiles.set(`${b.repo}/${b.path}`, new Uint8Array(Buffer.from(b.data!, "base64")));
    return Promise.resolve({ ok: true, reply: { type: "filePut", path: b.path, size: 0 } } as Answer);
  }
  return Promise.resolve({ ok: true, reply: { type: "ok" } } as Answer);
};
const sendToHost = (env: string, local: string, target: HostFileTarget) => {
  sent.push({ env, local, target });
  if (sendFails) return Promise.resolve({ ok: false, reason: "the link dropped" });
  // A path that is no file here, as a host path sent again is.
  if (local.startsWith("/home/")) return Promise.resolve({ ok: false, reason: "ENOENT", missing: true });
  const name = local.split("/").pop();
  return Promise.resolve({ ok: true, path: target.threadId ? target.path : `${target.workspaceDir}/dropped/${name}` });
};
const bridge: Record<string, unknown> = { ask, sendToHost };
Object.assign(window, {
  commandslate: new Proxy(bridge, {
    get: (target, name) => target[String(name)] ?? (String(name).startsWith("on") ? () => () => {} : () => Promise.resolve(null)),
  }),
});
const store = await import("./store.ts");
const { ask: askEngine, getState, hostFileAt, readHostText, sendIntoHostFolder, writeHostText } = store;

const onRemoteThread = (capabilities: string[]) =>
  Object.assign(getState(), {
    workspaceDir: LOCAL_SPACE,
    view: "thread",
    threadId: "t-remote",
    sendError: null,
    status: { state: "ready", capabilities: [] },
    remoteThreadHosts: { "t-remote": { environmentId: "env-laptop", workspaceDir: HOST_SPACE, hostName: "Laptop" } },
    environments: [{ id: "env-laptop", name: "Laptop", state: "ready", capabilities }],
  } as unknown as Partial<State>);

const reset = () => {
  asked.length = 0;
  sent.length = 0;
  sendFails = false;
};

test("a turn to a thread on another computer sends its files there first and names them by their paths there", async () => {
  onRemoteThread(["files1"]);
  reset();
  await askEngine({ type: "chatTurn", workspaceDir: LOCAL_SPACE, threadId: "t-remote", text: "look", attachments: ["/Users/me/shot.png", `${HOST_SPACE}/dropped/old.png`] }, "ok");
  assert.deepEqual(
    sent.map((s) => [s.env, s.local, s.target.workspaceDir]),
    [
      ["env-laptop", "/Users/me/shot.png", HOST_SPACE],
      ["env-laptop", `${HOST_SPACE}/dropped/old.png`, HOST_SPACE],
    ],
  );
  const turn = asked.find((a) => a.body.type === "chatTurn");
  assert.equal(turn?.env, "env-laptop");
  assert.deepEqual((turn?.body as { attachments: string[] }).attachments, [`${HOST_SPACE}/dropped/shot.png`, `${HOST_SPACE}/dropped/old.png`], "a path already there passes as it is");
});

test("a file that cannot be sent stops the turn with why, and an older host is never handed this computer's paths", async () => {
  onRemoteThread(["files1"]);
  reset();
  sendFails = true;
  await assert.rejects(
    askEngine({ type: "queueTurn", workspaceDir: LOCAL_SPACE, threadId: "t-remote", text: "look", attachments: ["/Users/me/shot.png"] }, "ok"),
    /Could not send shot\.png to Laptop: the link dropped/,
  );
  assert.equal(asked.length, 0, "the turn never went");

  onRemoteThread([]);
  reset();
  await assert.rejects(
    askEngine({ type: "chatTurn", workspaceDir: LOCAL_SPACE, threadId: "t-remote", text: "look", attachments: ["/Users/me/shot.png"] }, "ok"),
    /Attached files are on this computer and cannot be sent to Laptop/,
  );
  assert.equal(sent.length, 0);
  assert.equal(asked.length, 0, "the turn never went with paths only this computer has");
});

test("a markdown file of the thread's checkout there is read and saved there, whatever its letters", async () => {
  onRemoteThread(["files1"]);
  reset();
  hostFiles.set("app/docs/notes.md", new TextEncoder().encode("# Café ☕"));
  const file = hostFileAt(getState(), "app", "docs/notes.md");
  assert.deepEqual(file, { environmentId: "env-laptop", hostName: "Laptop", source: { workspaceDir: HOST_SPACE, threadId: "t-remote", repo: "app", path: "docs/notes.md" } });
  assert.equal(await readHostText(file!), "# Café ☕");
  assert.equal(await writeHostText(file!, "# Café ☕ — edited"), null);
  assert.equal(new TextDecoder().decode(hostFiles.get("app/docs/notes.md")), "# Café ☕ — edited");
  const put = asked.find((a) => a.body.type === "putFile");
  assert.equal(put?.env, "env-laptop");
  assert.equal((put?.body as { replace?: boolean }).replace, true);

  onRemoteThread([]);
  assert.equal(hostFileAt(getState(), "app", "docs/notes.md"), null, "an older host's files are not offered");
});

test("files dropped on a folder of the thread there go into it, each under its own name", async () => {
  onRemoteThread(["files1"]);
  reset();
  assert.equal(await sendIntoHostFolder("app", "art", ["/Users/me/a.png", "/Users/me/b.svg"]), true);
  assert.deepEqual(
    sent.map((s) => s.target),
    [
      { workspaceDir: HOST_SPACE, threadId: "t-remote", repo: "app", path: "art/a.png", replace: true },
      { workspaceDir: HOST_SPACE, threadId: "t-remote", repo: "app", path: "art/b.svg", replace: true },
    ],
  );
});
