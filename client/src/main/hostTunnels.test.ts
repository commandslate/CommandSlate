import assert from "node:assert/strict";
import { connect, createServer, type Socket } from "node:net";
import { test } from "node:test";

import type { Answer, RequestBody } from "../shared/bridge.ts";
import { loopbackPort, onLocalPort } from "../shared/loopbackUrl.ts";
import { HostTunnels } from "./hostTunnels.ts";

/**
 * A paired computer's engine as tun1 answers, with its "dev server" an echo
 * in capitals: openTunnel connects, input goes to it, its output comes back
 * under the tunnel's id.
 */
/** Every socket a test opens, ended with it so nothing keeps the run alive. */
const opened = new Set<Socket>();
const track = (socket: Socket): Socket => {
  opened.add(socket);
  socket.once("close", () => opened.delete(socket));
  return socket;
};
const endAll = () => {
  for (const socket of opened) socket.destroy();
};

function fakeHost(devPort: number) {
  const sockets = new Map<string, Socket>();
  const asked: string[] = [];
  let next = 1;
  const tunnels: { current: HostTunnels | null } = { current: null };
  const ask = async (_: string, body: RequestBody): Promise<Answer> => {
    const b = body as unknown as { type: string; port?: number; tunnelId?: string };
    asked.push(b.type);
    if (b.type === "closeTunnel") {
      sockets.get(b.tunnelId!)?.destroy();
      return { ok: true, reply: { type: "ok" } } as Answer;
    }
    if (b.port !== devPort) return { ok: false, reason: "nothing answers on that port" };
    const id = `tun-${next++}`;
    const socket = track(connect(devPort, "127.0.0.1"));
    await new Promise((done) => socket.once("connect", done));
    socket.on("data", (bytes: Buffer) => tunnels.current!.output(id, bytes));
    socket.on("end", () => tunnels.current!.closed(id));
    sockets.set(id, socket);
    return { ok: true, reply: { type: "tunnelOpened", tunnelId: id, port: devPort } } as Answer;
  };
  const input = (_: string, id: string, data: Buffer) => {
    const socket = sockets.get(id);
    if (data.length === 0) socket?.end();
    else socket?.write(data);
  };
  return { ask, input, asked, tunnels };
}

function devServer(): Promise<{ port: number; close: () => void }> {
  const server = createServer((socket) => {
    track(socket);
    socket.on("data", (bytes) => {
      if (bytes.toString().startsWith("bye")) socket.end();
      else socket.write(bytes.toString().toUpperCase());
    });
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done({ port: (server.address() as { port: number }).port, close: () => server.close() })));
}

async function talk(port: number, line: string): Promise<{ socket: Socket; heard: Promise<string> }> {
  const socket = track(connect(port, "127.0.0.1"));
  await new Promise((done) => socket.once("connect", done));
  const heard = new Promise<string>((done) => socket.once("data", (b: Buffer) => done(b.toString())));
  socket.write(line);
  return { socket, heard };
}

test("a host's port is opened here and carries both ways", async () => {
  const dev = await devServer();
  const host = fakeHost(dev.port);
  const tunnels = new HostTunnels({ ask: host.ask, input: host.input });
  host.tunnels.current = tunnels;
  try {
    const forwarded = await tunnels.forward("env-1", dev.port);
    assert.equal(forwarded.ok, true);
    const here = (forwarded as { port: number }).port;
    // Its own number is taken here (the dev server has it), so another is picked.
    assert.notEqual(here, dev.port);
    assert.deepEqual(await tunnels.forward("env-1", dev.port), forwarded, "one listener per port");

    const { socket, heard } = await talk(here, "get /");
    assert.equal(await heard, "GET /");
    // The server hangs up: so does the socket here.
    const ended = new Promise((done) => socket.once("end", done));
    socket.write("bye");
    await ended;
    socket.destroy();

    // The host goes away: open sockets close, the listener stays for when it is back.
    const second = await talk(here, "again");
    assert.equal(await second.heard, "AGAIN");
    const closed = new Promise((done) => second.socket.once("close", done));
    tunnels.dropConnections("env-1");
    await closed;
    assert.equal((await talk(here, "back")).socket.destroyed, false);
  } finally {
    tunnels.closeAll();
    endAll();
    dev.close();
  }
});

test("a port nothing answers on there closes the connection here", async () => {
  const dev = await devServer();
  const host = fakeHost(dev.port);
  const tunnels = new HostTunnels({ ask: host.ask, input: host.input });
  host.tunnels.current = tunnels;
  try {
    const free = await devServer();
    free.close();
    const forwarded = await tunnels.forward("env-1", free.port);
    assert.equal(forwarded.ok, true);
    const socket = track(connect((forwarded as { port: number }).port, "127.0.0.1"));
    await new Promise((done) => socket.once("close", done));
    assert.deepEqual(await tunnels.forward("env-1", 0), { ok: false, reason: "port is 1 to 65535" });
  } finally {
    tunnels.closeAll();
    endAll();
    dev.close();
  }
});

test("loopback URLs are seen and moved to the port here", () => {
  assert.equal(loopbackPort("http://localhost:5173/app?x=1"), 5173);
  assert.equal(loopbackPort("http://127.0.0.1/"), 80);
  assert.equal(loopbackPort("https://[::1]:8443/"), 8443);
  assert.equal(loopbackPort("http://0.0.0.0:3000"), 3000);
  assert.equal(loopbackPort("https://example.com:3000"), null);
  assert.equal(loopbackPort("file:///tmp/x.html"), null);
  assert.equal(loopbackPort("not a url"), null);
  assert.equal(onLocalPort("http://localhost:5173/app?x=1#top", 61234), "http://localhost:61234/app?x=1#top");
  assert.equal(onLocalPort("http://0.0.0.0:3000/", 3000), "http://127.0.0.1:3000/");
});
