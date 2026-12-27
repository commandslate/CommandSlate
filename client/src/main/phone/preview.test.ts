import assert from "node:assert/strict";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { localTarget, OPEN_PATH, PASS_IDLE_MS, startPreviewDoor, TICKET_MS } from "./preview.ts";

const ADDRESS = "pc.tail1234.ts.net:8443";

function ask(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((done, failed) => {
    const sent = request({ host: "127.0.0.1", port, path, headers: { host: ADDRESS, ...headers } }, (answer) => {
      let body = "";
      answer.on("data", (chunk) => (body += chunk));
      answer.on("end", () => done({ status: answer.statusCode ?? 0, headers: answer.headers, body }));
    });
    sent.on("error", failed);
    sent.end();
  });
}

test("only a loopback web address on a port that is not this app's is a target", () => {
  assert.deepEqual(localTarget("http://localhost:5173/app?x=1"), { port: 5173, path: "/app?x=1" });
  assert.deepEqual(localTarget("http://127.0.0.1:3000"), { port: 3000, path: "/" });
  for (const url of ["https://localhost:5173", "http://example.com:5173", "http://192.168.1.4:5173", "http://localhost.evil.com:5173", "http://user:pw@localhost:5173", "http://localhost:22", "http://localhost", "file:///etc/passwd", "nonsense"]) assert.equal(localTarget(url), null, url);
  assert.equal(localTarget("http://localhost:5173", [5173]), null);
});

test("the door passes a phone to the one server its ticket names, and nobody else anywhere", async () => {
  const seen: IncomingHttpHeaders[] = [];
  const app = createServer((req, res) => (seen.push(req.headers), res.end(`app ${req.url}`)));
  const other = createServer((_req, res) => res.end("other"));
  await new Promise<void>((ready) => app.listen(0, "127.0.0.1", () => ready()));
  await new Promise<void>((ready) => other.listen(0, "127.0.0.1", () => ready()));
  const appPort = (app.address() as AddressInfo).port;
  let now = 1_000;
  const paired = new Set(["phone"]);
  let address: string | null = ADDRESS;
  const door = await startPreviewDoor({ port: 0, address: () => address, paired: (id) => paired.has(id), now: () => now });
  try {
    // No pass, a made-up pass, a made-up ticket.
    assert.equal((await ask(door.port, "/")).status, 401);
    assert.equal((await ask(door.port, "/", { cookie: "__cs_preview=made-up" })).status, 401);
    assert.equal((await ask(door.port, `${OPEN_PATH}?t=made-up`)).status, 403);

    const link = door.ticket("phone", appPort, "/start?a=1");
    // Another name for this computer, and the internet's way in, get nothing: not even with a good ticket.
    assert.equal((await ask(door.port, link, { host: "evil.example" })).status, 421);
    assert.equal((await ask(door.port, link, { "tailscale-funnel-request": "?1" })).status, 403);

    const entered = await ask(door.port, link);
    assert.equal(entered.status, 303);
    assert.equal(entered.headers.location, "/start?a=1");
    const set = entered.headers["set-cookie"]?.[0] ?? "";
    assert.match(set, /HttpOnly; Secure; SameSite=Lax/);
    const cookie = set.split(";")[0]!;
    // A ticket works once.
    assert.equal((await ask(door.port, link)).status, 403);

    const got = await ask(door.port, "/start?a=1", { cookie: `theirs=1; ${cookie}`, origin: `https://${ADDRESS}` });
    assert.equal(got.body, "app /start?a=1");
    // The app sees its own name and never the pass.
    assert.equal(seen.at(-1)?.host, `localhost:${appPort}`);
    assert.equal(seen.at(-1)?.cookie, "theirs=1");
    assert.equal(seen.at(-1)?.origin, `http://localhost:${appPort}`);

    // The pass is for that server alone, whatever the request says.
    assert.equal((await ask(door.port, `http://127.0.0.1:${(other.address() as AddressInfo).port}/`, { cookie })).body.startsWith("app "), true);

    // Not while the address is unknown, not after a long quiet, not once the phone is removed.
    address = null;
    assert.equal((await ask(door.port, "/", { cookie })).status, 421);
    address = ADDRESS;
    now += PASS_IDLE_MS + 1;
    assert.equal((await ask(door.port, "/", { cookie })).status, 401);

    const late = door.ticket("phone", appPort, "/");
    now += TICKET_MS + 1;
    assert.equal((await ask(door.port, late)).status, 403);

    const again = (await ask(door.port, door.ticket("phone", appPort, "/"))).headers["set-cookie"]![0]!.split(";")[0]!;
    assert.equal((await ask(door.port, "/", { cookie: again })).status, 200);
    door.cut("phone");
    assert.equal((await ask(door.port, "/", { cookie: again })).status, 401);
    const gone = door.ticket("phone", appPort, "/");
    paired.delete("phone");
    assert.equal((await ask(door.port, gone)).status, 403);

    // A ticket's path cannot send the phone to another site.
    paired.add("phone");
    assert.equal((await ask(door.port, door.ticket("phone", appPort, "//evil.example/"))).headers.location, "/");
  } finally {
    await door.close();
    app.close();
    other.close();
  }
});
