// The web bridge against a stand-in socket: what it sends, when, and what it
// makes of what the gateway says back.
import assert from "node:assert/strict";
import { test } from "node:test";

import { CHANNEL, type BridgeEvent, type EngineStatus } from "../shared/bridge.ts";
import { decodeMessage, encodeMessage, encodeOutput, GATEWAY_PROTOCOL, type GatewayCall } from "../shared/gatewayProtocol.ts";
import { createWebBridge, takeToken, type WebSocketLike } from "./webBridge.ts";

const TOKEN = "ab".repeat(32);
const ORIGIN = "http://127.0.0.1:45678";

class FakeSocket implements WebSocketLike {
  binaryType = "blob";
  readyState = 0;
  sent: GatewayCall[] = [];
  closed = false;
  onopen: WebSocketLike["onopen"] = null;
  onmessage: WebSocketLike["onmessage"] = null;
  onclose: WebSocketLike["onclose"] = null;
  onerror: WebSocketLike["onerror"] = null;
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {}
  send(data: string): void {
    this.sent.push(decodeMessage(data) as GatewayCall);
  }
  close(): void {
    this.closed = true;
  }
  /** The gateway's hello, with the socket open. */
  open(fileKey = "k".repeat(64)): void {
    this.readyState = 1;
    this.onopen?.({});
    this.say({ hello: { tab: 1, fileKey } });
  }
  say(message: unknown): void {
    this.onmessage?.({ data: encodeMessage(message) });
  }
  drop(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1006 });
  }
}

function setUp(token: string | null = TOKEN) {
  const sockets: FakeSocket[] = [];
  const retries: (() => void)[] = [];
  const bridge = createWebBridge({
    origin: ORIGIN,
    token,
    connect: (url, protocols) => {
      const socket = new FakeSocket(url, protocols);
      sockets.push(socket);
      return socket;
    },
    focused: () => true,
    later: (run) => void retries.push(run),
  });
  const events: BridgeEvent[] = [];
  bridge.onEvent((event) => void events.push(event));
  return { bridge, sockets, retries, events };
}

const tick = () => new Promise((done) => setImmediate(done));

test("connects to the gateway's socket with the token as a subprotocol", () => {
  const { sockets } = setUp();
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0]!.url, "ws://127.0.0.1:45678/ws");
  assert.deepEqual(sockets[0]!.protocols, [GATEWAY_PROTOCOL, `cs-token.${TOKEN}`]);
});

test("calls wait for the hello, then are answered by id", async () => {
  const { bridge, sockets } = setUp();
  const socket = sockets[0]!;
  const machine = bridge.machine();
  const reply = bridge.ask({ type: "list" });
  assert.equal(socket.sent.length, 0, "nothing is sent before the hello");
  socket.open();
  assert.deepEqual(
    socket.sent.map((c) => c.ch),
    [CHANNEL.machine, CHANNEL.ask],
  );
  const [first, second] = socket.sent;
  assert.notEqual(first!.id, second!.id);
  socket.say({ id: second!.id, ok: false, error: "refused" });
  socket.say({ id: first!.id, ok: true, value: { platform: "darwin" } });
  assert.deepEqual(await machine, { platform: "darwin" });
  await assert.rejects(reply, /refused/);
});

test("a fire-and-forget input carries no id, and bytes survive the trip", () => {
  const { bridge, sockets } = setUp();
  sockets[0]!.open();
  bridge.input("s1", "ls\n");
  void bridge.savePasted("png", new Uint8Array([0, 1, 255]));
  const [input, saved] = sockets[0]!.sent;
  assert.equal(input!.id, undefined);
  assert.deepEqual(input!.args, ["s1", "ls\n"]);
  assert.ok(saved!.args[1] instanceof Uint8Array);
  assert.deepEqual([...(saved!.args[1] as Uint8Array)], [0, 1, 255]);
});

test("events and binary output reach the listeners", () => {
  const { sockets, events } = setUp();
  const socket = sockets[0]!;
  socket.open();
  socket.say({ event: { type: "popped", threads: ["t1"] } });
  const frame = encodeOutput("s1", new Uint8Array([104, 105]));
  socket.onmessage?.({ data: frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength) });
  assert.deepEqual(events[0], { type: "popped", threads: ["t1"] });
  const output = events[1] as Extract<BridgeEvent, { type: "output" }>;
  assert.equal(output.type, "output");
  assert.equal(output.sessionId, "s1");
  assert.deepEqual([...output.bytes], [104, 105]);
});

test("cs-file addresses become the gateway's, under the key it said", async () => {
  const { bridge, sockets } = setUp();
  assert.equal(bridge.localUrl("cs-file://backdrop/a.png"), "cs-file://backdrop/a.png", "unchanged before the hello");
  sockets[0]!.open("f".repeat(64));
  assert.equal(bridge.localUrl("cs-file://backdrop/a.png"), `${ORIGIN}/cs-file/${"f".repeat(64)}/backdrop/a.png`);
  assert.equal(bridge.localUrl("https://example.com/a.png"), "https://example.com/a.png");
  const read = bridge.readShown("/x/a.png");
  const call = sockets[0]!.sent.at(-1)!;
  sockets[0]!.say({ id: call.id, ok: true, value: { kind: "url", url: "cs-file://shown/1/a.png" } });
  assert.deepEqual(await read, { kind: "url", url: `${ORIGIN}/cs-file/${"f".repeat(64)}/shown/1/a.png` });
});

test("a dropped socket fails what is waiting, says so, reconnects and rereads", async () => {
  const { bridge, sockets, retries, events } = setUp();
  sockets[0]!.open();
  const waiting = bridge.machine();
  sockets[0]!.drop();
  await assert.rejects(waiting, /closed/);
  assert.equal((events.at(-1) as { status: EngineStatus }).status.state, "starting");
  assert.equal((await bridge.status()).state, "starting");
  retries.shift()!();
  assert.equal(sockets.length, 2);
  sockets[1]!.open();
  const reread = sockets[1]!.sent.at(-1)!;
  assert.equal(reread.ch, CHANNEL.status);
  sockets[1]!.say({ id: reread.id, ok: true, value: { state: "ready", dataDir: "/d" } });
  await tick();
  assert.deepEqual(events.at(-1), { type: "status", status: { state: "ready", dataDir: "/d" } });
});

test("gives up after repeated failures, and calls then fail at once", async () => {
  const { bridge, sockets, retries } = setUp();
  for (let i = 0; i < 9; i++) {
    sockets.at(-1)!.drop();
    retries.shift()?.();
  }
  assert.equal(retries.length, 0);
  const status = await bridge.status();
  assert.equal(status.state, "lost");
  await assert.rejects(bridge.machine(), /not running/);
});

test("without a token the tab never connects and says why", async () => {
  const { bridge, sockets } = setUp(null);
  assert.equal(sockets.length, 0);
  const status = await bridge.status();
  assert.equal(status.state, "lost");
  assert.match(status.why ?? "", /without its key/);
  await assert.rejects(bridge.ask({ type: "list" }));
});

test("app-window features answer quietly in a tab", async () => {
  const { bridge } = setUp();
  assert.equal(bridge.capabilities.tab, true);
  assert.equal(bridge.capabilities.browserPanel, false);
  assert.equal(bridge.pathOf({} as File), "");
  assert.equal(await bridge.capture(), false);
  assert.equal(await bridge.pinWindow(true), false);
  assert.equal(await bridge.pendingUpdate(), null);
  await assert.rejects(bridge.browserControl({ request: { requestId: "r1" } } as Parameters<typeof bridge.browserControl>[0]));
});

test("the token is taken from the fragment once, then kept for the tab", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const replaced: string[] = [];
  assert.equal(takeToken({ hash: `#${TOKEN}`, pathname: "/", search: "" }, storage, (url) => void replaced.push(url)), TOKEN);
  assert.deepEqual(replaced, ["/"], "the fragment leaves the address bar");
  assert.equal(takeToken({ hash: "", pathname: "/", search: "" }, storage, () => assert.fail("nothing to strip")), TOKEN);
  assert.equal(takeToken({ hash: "#not-a-token", pathname: "/", search: "" }, { getItem: () => null, setItem: () => undefined }, () => undefined), null);
});
