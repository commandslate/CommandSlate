import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { request, type IncomingHttpHeaders } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import type { BridgeEvent } from "../../shared/bridge.ts";
import { CHANNEL } from "../../shared/bridge.ts";
import { decodeMessage, decodeOutput, encodeMessage, GATEWAY_PROTOCOL, TOKEN_PROTOCOL_PREFIX } from "../../shared/gatewayProtocol.ts";
import type { Caller, Registry } from "../registry.ts";
import { createGateway, type Gateway } from "./gateway.ts";
import { assertLoopback, hostAllowed, originAllowed, sameSecret, tokenFromProtocols } from "./security.ts";
import { filePolicy, startGatewayServer, tabIndex } from "./server.ts";

// ---------------------------------------------------------------- a test client

type Upgrade = { status: number; socket?: Socket; head?: Buffer; protocol?: string };

/** An upgrade with exactly these headers, as a browser (or an attacker's page) would send it. */
function upgrade(port: number, headers: Record<string, string>, path = "/ws"): Promise<Upgrade> {
  return new Promise((done, fail) => {
    const asked = request({
      host: "127.0.0.1",
      port,
      path,
      // Host and Origin are the test's to set; Node fills Host only when absent.
      setHost: false,
      headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": randomBytes(16).toString("base64"), ...headers },
    });
    asked.on("upgrade", (response, socket, head) => done({ status: response.statusCode ?? 0, socket, head, protocol: response.headers["sec-websocket-protocol"] as string }));
    asked.on("response", (response) => {
      response.resume();
      done({ status: response.statusCode ?? 0 });
    });
    asked.on("error", fail);
    asked.end();
  });
}

/** A plain GET with these headers; the status and headers. */
function get(port: number, path: string, headers: Record<string, string>, method = "GET"): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((done, fail) => {
    const asked = request({ host: "127.0.0.1", port, path, method, setHost: false, headers }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("end", () => done({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    asked.on("error", fail);
    asked.end();
  });
}

/** One masked text frame, as a browser sends it. */
function clientFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const mask = randomBytes(4);
  const length = payload.length;
  const head = length < 126 ? Buffer.from([0x81, 0x80 | length]) : Buffer.from([0x81, 0x80 | 126, length >> 8, length & 0xff]);
  const masked = Buffer.from(payload.map((b, i) => b ^ mask[i & 3]!));
  return Buffer.concat([head, mask, masked]);
}

/** Reads the server's frames off [socket] as they come: text as strings, binary as bytes. */
function frames({ socket, head }: Upgrade): { next(): Promise<string | Uint8Array>; closed: Promise<void> } {
  let buffer = Buffer.alloc(0);
  const queue: (string | Uint8Array)[] = [];
  const waiting: ((frame: string | Uint8Array) => void)[] = [];
  const take = (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      let length = buffer[1]! & 0x7f;
      let offset = 2;
      if (length === 126) [length, offset] = [buffer.readUInt16BE(2), 4];
      else if (length === 127) [length, offset] = [Number(buffer.readBigUInt64BE(2)), 10];
      if (buffer.length < offset + length) return;
      const opcode = buffer[0]! & 0x0f;
      const payload = buffer.subarray(offset, offset + length);
      buffer = buffer.subarray(offset + length);
      const frame = opcode === 1 ? payload.toString("utf8") : new Uint8Array(payload);
      if (opcode === 8) continue;
      const taker = waiting.shift();
      if (taker) taker(frame);
      else queue.push(frame);
    }
  };
  // The first frames may come in the same packet as the 101.
  if (head && head.length > 0) take(head);
  socket!.on("data", take);
  const closed = new Promise<void>((done) => socket!.on("close", () => done()));
  return { next: () => (queue.length > 0 ? Promise.resolve(queue.shift()!) : new Promise((done) => waiting.push(done))), closed };
}

// ---------------------------------------------------------------- the gateway under test

let renderer: string;
let gateway: Gateway;
let port: number;
let token: string;
const calls: { channel: string; caller: Caller; args: readonly unknown[] }[] = [];

/** A registry whose handlers say what they were asked. */
const registry: Pick<Registry, "call"> = {
  async call(channel, caller, args) {
    calls.push({ channel, caller, args });
    if (channel === CHANNEL.status) return { state: "ready", dataDir: "/data" };
    if (channel === CHANNEL.ask) return { ok: true, reply: { type: "ok", echoed: args[0] } };
    if (channel === CHANNEL.savePasted) return `/tmp/pasted.${String(args[0])}.${(args[1] as Uint8Array).length}`;
    throw new Error(`no handler for ${channel}`);
  },
};

before(async () => {
  renderer = await mkdtemp(join(tmpdir(), "cs-gateway-"));
  await mkdir(join(renderer, "assets"));
  await writeFile(
    join(renderer, "index.html"),
    `<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' cs-file:; frame-src cs-file:" /></head><body></body></html>`,
  );
  await writeFile(join(renderer, "assets", "app.js"), "console.log('app')");
  await writeFile(join(renderer, ".secret"), "nope");
  await writeFile(join(tmpdir(), "cs-gateway-outside.txt"), "outside");
  gateway = createGateway({
    registry,
    rendererDir: renderer,
    answerLocal: async (asked) => new Response(`local ${asked.url}`, { headers: { "Content-Security-Policy": "img-src cs-file: data:; sandbox allow-scripts" } }),
    portFile: join(renderer, "port.json"),
    log: () => undefined,
  });
  const address = new URL(await gateway.address());
  port = Number(address.port);
  token = address.hash.slice(1);
});

after(async () => {
  await gateway.stop();
  await rm(renderer, { recursive: true, force: true });
});

const host = () => `127.0.0.1:${port}`;
const origin = () => `http://127.0.0.1:${port}`;
const protocols = (t: string) => `${GATEWAY_PROTOCOL}, ${TOKEN_PROTOCOL_PREFIX}${t}`;

// ---------------------------------------------------------------- the checks

test("the address carries the token in its fragment only, on loopback", async () => {
  const address = new URL(await gateway.address());
  assert.equal(address.hostname, "127.0.0.1");
  assert.equal(address.pathname, "/");
  assert.equal(address.search, "");
  assert.match(token, /^[0-9a-f]{64}$/);
});

test("a socket without the token, or with a wrong one, is refused", async () => {
  assert.equal((await upgrade(port, { Host: host(), Origin: origin(), "Sec-WebSocket-Protocol": GATEWAY_PROTOCOL })).status, 401);
  assert.equal((await upgrade(port, { Host: host(), Origin: origin() })).status, 401);
  const wrong = token.slice(0, -1) + (token.endsWith("0") ? "1" : "0");
  assert.equal((await upgrade(port, { Host: host(), Origin: origin(), "Sec-WebSocket-Protocol": protocols(wrong) })).status, 401);
  assert.equal((await upgrade(port, { Host: host(), Origin: origin(), "Sec-WebSocket-Protocol": protocols(`${token}0`) })).status, 401);
  // The token alone, without the gateway's protocol, is not a tab either.
  assert.equal((await upgrade(port, { Host: host(), Origin: origin(), "Sec-WebSocket-Protocol": `${TOKEN_PROTOCOL_PREFIX}${token}` })).status, 401);
});

test("a socket from another site's page is refused, token or not", async () => {
  for (const foreign of ["http://evil.example", `http://127.0.0.1:${port + 1}`, "null", `https://127.0.0.1:${port}`, `http://127.0.0.1.evil.example:${port}`]) {
    assert.equal((await upgrade(port, { Host: host(), Origin: foreign, "Sec-WebSocket-Protocol": protocols(token) })).status, 403, foreign);
  }
  assert.equal((await upgrade(port, { Host: host(), "Sec-WebSocket-Protocol": protocols(token) })).status, 403, "no Origin");
});

test("a request naming another host is refused (DNS rebinding)", async () => {
  for (const name of [`evil.example:${port}`, `127.0.0.1:${port + 1}`, "127.0.0.1", `0.0.0.0:${port}`, `[::1]:${port}`]) {
    assert.equal((await upgrade(port, { Host: name, Origin: origin(), "Sec-WebSocket-Protocol": protocols(token) })).status, 421, name);
    assert.equal((await get(port, "/", { Host: name })).status, 421, name);
  }
  // Node itself refuses an HTTP/1.1 request with no Host.
  assert.ok([400, 421].includes((await get(port, "/", {})).status), "no Host");
});

test("the right tab opens, and its calls reach the handlers as a tab", async () => {
  const opened = await upgrade(port, { Host: `localhost:${port}`, Origin: `http://localhost:${port}`, "Sec-WebSocket-Protocol": protocols(token) });
  assert.equal(opened.status, 101);
  assert.equal(opened.protocol, GATEWAY_PROTOCOL);
  const socket = opened.socket!;
  const read = frames(opened);
  const hello = decodeMessage((await read.next()) as string) as { hello: { tab: number; fileKey: string } };
  assert.ok(hello.hello.tab > 0);
  assert.match(hello.hello.fileKey, /^[0-9a-f]{64}$/);
  assert.notEqual(hello.hello.fileKey, token);

  socket.write(clientFrame(encodeMessage({ id: 1, ch: CHANNEL.status, args: [] })));
  assert.deepEqual(decodeMessage((await read.next()) as string), { id: 1, ok: true, value: { state: "ready", dataDir: "/data" } });
  assert.equal(calls.at(-1)!.caller.kind, "tab");

  // Bytes in a call arrive as bytes.
  socket.write(clientFrame(encodeMessage({ id: 2, ch: CHANNEL.savePasted, args: ["png", new Uint8Array([1, 2, 3])] })));
  assert.deepEqual(decodeMessage((await read.next()) as string), { id: 2, ok: true, value: "/tmp/pasted.png.3" });

  // A window's role is refused without a handler running.
  const before = calls.length;
  socket.write(clientFrame(encodeMessage({ id: 3, ch: CHANNEL.ask, args: [{ type: "hostOutsideAgents", workspaceDirs: [] }] })));
  const refused = decodeMessage((await read.next()) as string) as { id: number; ok: true; value: { ok: boolean; code: string } };
  assert.equal(refused.value.ok, false);
  assert.equal(refused.value.code, "notInTab");
  socket.write(clientFrame(encodeMessage({ id: 4, ch: CHANNEL.browserControl, args: [{}] })));
  assert.deepEqual(decodeMessage((await read.next()) as string), { id: 4, ok: false, error: "cs:browser-control is not available in a browser tab" });
  socket.write(clientFrame(encodeMessage({ id: 5, ch: CHANNEL.popOut, args: ["t1", "/w"] })));
  assert.deepEqual(decodeMessage((await read.next()) as string), { id: 5, ok: true });
  assert.equal(calls.length, before, "no handler ran for a refused call");

  // Events reach the tab: JSON, and a terminal's output as a binary frame.
  gateway.broadcast({ type: "lines", sessionId: "s1", count: 2 });
  assert.deepEqual(decodeMessage((await read.next()) as string), { event: { type: "lines", sessionId: "s1", count: 2 } });
  gateway.broadcast({ type: "output", sessionId: "s1", bytes: new Uint8Array([104, 105]) });
  const output = decodeOutput((await read.next()) as Uint8Array) as Extract<BridgeEvent, { type: "output" }>;
  assert.equal(output.sessionId, "s1");
  assert.deepEqual([...output.bytes], [104, 105]);
  // What only an app window acts on never goes to a tab.
  gateway.broadcast({ type: "browserActivity", activity: {} as never });
  gateway.broadcast({ type: "lines", sessionId: "s2", count: 1 });
  assert.deepEqual(decodeMessage((await read.next()) as string), { event: { type: "lines", sessionId: "s2", count: 1 } });

  // A message that is not a call ends the tab; nobody else.
  assert.equal(gateway.tabs, 1);
  socket.write(clientFrame("not json"));
  await read.closed;
  assert.equal(gateway.tabs, 0);
});

test("only the renderer's build is served, and never with a CORS header", async () => {
  const index = await get(port, "/", { Host: host() });
  assert.equal(index.status, 200);
  assert.equal(index.headers["access-control-allow-origin"], undefined);
  assert.equal(index.headers["x-frame-options"], "DENY");
  assert.equal(index.headers["referrer-policy"], "no-referrer");
  assert.match(index.body, /connect-src 'self' ws:\/\/127\.0\.0\.1:\d+\/ws/);
  assert.doesNotMatch(index.body, /cs-file:/);
  assert.equal((await get(port, "/assets/app.js", { Host: host() })).status, 200);
  for (const path of ["/.secret", "/../cs-gateway-outside.txt", "/%2e%2e/cs-gateway-outside.txt", "/assets/../../cs-gateway-outside.txt", "/assets/%2e%2e/%2e%2e/cs-gateway-outside.txt", "/assets"]) {
    assert.equal((await get(port, path, { Host: host() })).status, 404, path);
  }
  assert.equal((await get(port, "/", { Host: host() }, "POST")).status, 405);
});

test("a cs-file: address needs the file key, never the token", async () => {
  const opened = await upgrade(port, { Host: host(), Origin: origin(), "Sec-WebSocket-Protocol": protocols(token) });
  const read = frames(opened);
  const { hello } = decodeMessage((await read.next()) as string) as { hello: { fileKey: string } };
  opened.socket!.destroy();

  const served = await get(port, `/cs-file/${hello.fileKey}/shown/Users/a/page.html`, { Host: host() });
  assert.equal(served.status, 200);
  assert.equal(served.body, "local cs-file://shown/Users/a/page.html");
  assert.equal(served.headers["content-security-policy"], `img-src http://127.0.0.1:${port}/cs-file/${hello.fileKey}/ http://localhost:${port}/cs-file/${hello.fileKey}/ data:; sandbox allow-scripts`);
  assert.equal((await get(port, `/cs-file/${token}/shown/Users/a/page.html`, { Host: host() })).status, 404);
  assert.equal((await get(port, "/cs-file/nope/shown/Users/a/page.html", { Host: host() })).status, 404);
  assert.equal((await get(port, `/cs-file/${hello.fileKey}/shown/x`, { Host: `evil.example:${port}` })).status, 421);
});

test("the gateway never binds anything but loopback", async () => {
  for (const wild of ["0.0.0.0", "::", "", "192.168.1.2", "localhost"]) {
    assert.throws(() => assertLoopback(wild), /binds 127\.0\.0\.1 only/);
    await assert.rejects(
      startGatewayServer({ host: wild, port: 0, token: "t", fileKey: "k", rendererDir: renderer, answerLocal: async () => new Response(null), onSocket: () => undefined }),
      /binds 127\.0\.0\.1 only/,
    );
  }
});

test("the checks on their own", () => {
  assert.equal(sameSecret("abc", "abc"), true);
  assert.equal(sameSecret("abd", "abc"), false);
  assert.equal(sameSecret("", ""), false);
  assert.equal(sameSecret(null, "abc"), false);
  assert.equal(hostAllowed("LOCALHOST:5", 5), true);
  assert.equal(hostAllowed("localhost:5.evil", 5), false);
  assert.equal(originAllowed("http://localhost:5", 5), true);
  assert.equal(originAllowed("http://localhost:5/", 5), false);
  assert.equal(tokenFromProtocols(["cs-gateway.1, cs-token.xyz"]), "xyz");
  assert.equal(tokenFromProtocols(undefined), null);
});

test("a tab's page points its cs-file: sources at the gateway", () => {
  const html = `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data: cs-file:; frame-src cs-file:" />`;
  const out = tabIndex(html, 4000, "key");
  assert.equal(
    out,
    `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data: http://127.0.0.1:4000/cs-file/key/ http://localhost:4000/cs-file/key/; frame-src http://127.0.0.1:4000/cs-file/key/ http://localhost:4000/cs-file/key/; connect-src 'self' ws://127.0.0.1:4000/ws ws://localhost:4000/ws" />`,
  );
  // A plugin's frame policy gains no way to reach the socket.
  assert.equal(filePolicy("default-src 'none'; script-src 'unsafe-inline'; sandbox allow-scripts", 4000, "key"), "default-src 'none'; script-src 'unsafe-inline'; sandbox allow-scripts");
});
