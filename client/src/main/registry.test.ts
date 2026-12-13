import assert from "node:assert/strict";
import { test } from "node:test";

import type { WebContents } from "electron";

import type { BridgeEvent } from "../shared/bridge.ts";
import { createRegistry, type Caller, type IpcLike } from "./registry.ts";

type Listener = (event: { sender: WebContents }, ...args: unknown[]) => unknown;

/** ipcMain's two doors, kept so a test can knock as a window would. */
function fakeIpc() {
  const handled = new Map<string, Listener>();
  const heard = new Map<string, Listener>();
  const ipc: IpcLike = {
    handle: (channel, listener) => void handled.set(channel, listener),
    on: (channel, listener) => heard.set(channel, listener),
  };
  return { ipc, handled, heard };
}

const sender = { id: 7 } as unknown as WebContents;
const tab = (told: BridgeEvent[] = []): Caller => ({ kind: "tab", id: 1, tell: (event) => void told.push(event) });

test("one handler answers a window over ipcMain and a tab over the gateway", async () => {
  const { ipc, handled } = fakeIpc();
  const registry = createRegistry(ipc);
  const callers: Caller[] = [];
  registry.handle("cs:sum", (caller, a: number, b: number) => {
    callers.push(caller);
    return a + b;
  });
  assert.equal(await handled.get("cs:sum")!({ sender }, 2, 3), 5);
  assert.equal(await registry.call("cs:sum", tab(), [4, 5]), 9);
  assert.deepEqual(
    callers.map((c) => c.kind),
    ["window", "tab"],
  );
  assert.equal(callers[0]!.kind === "window" && callers[0]!.sender, sender);
});

test("a send channel runs for both and answers a tab nothing", async () => {
  const { ipc, heard } = fakeIpc();
  const registry = createRegistry(ipc);
  const got: unknown[] = [];
  registry.on("cs:input", (_caller, data: string) => {
    got.push(data);
    return "ignored";
  });
  heard.get("cs:input")!({ sender }, "from window");
  assert.equal(await registry.call("cs:input", tab(), ["from tab"]), undefined);
  assert.deepEqual(got, ["from window", "from tab"]);
  assert.equal(registry.kindOf("cs:input"), "send");
});

test("a channel is registered once, and an unknown one is refused", async () => {
  const registry = createRegistry(fakeIpc().ipc);
  registry.handle("cs:status", () => "ready");
  assert.throws(() => registry.handle("cs:status", () => "again"), /has a handler already/);
  assert.throws(() => registry.on("cs:status", () => undefined), /has a handler already/);
  await assert.rejects(registry.call("cs:nothing", tab(), []), /no handler for cs:nothing/);
  assert.equal(registry.kindOf("cs:nothing"), null);
  assert.deepEqual(registry.channels(), ["cs:status"]);
});

test("a handler's failure reaches the tab that asked", async () => {
  const registry = createRegistry(fakeIpc().ipc);
  registry.handle("cs:boom", async () => {
    throw new Error("nope");
  });
  await assert.rejects(registry.call("cs:boom", tab(), []), /nope/);
});
