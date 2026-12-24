import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { fetchPermitted } from "./fetchPermitted.ts";

test("a redirect is followed only to a permitted address, and carries no sign-in to another origin", async () => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.headers.host!.split(":")[0]}${req.url} ${req.headers.authorization ?? "-"}`);
    const port = (server.address() as AddressInfo).port;
    const to = { "/same": "/end", "/other": `http://localhost:${port}/end`, "/loop": "/loop" }[req.url!];
    if (to) res.writeHead(302, { location: to }).end();
    else res.end("done");
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const init = { method: "POST", body: "x", headers: { authorization: "key" } };
    const only = (to: URL) => assert.equal(to.hostname, "127.0.0.1");

    assert.equal(await (await fetchPermitted(new URL("/same", base), init, only)).text(), "done");
    assert.deepEqual(seen.splice(0), ["POST 127.0.0.1/same key", "GET 127.0.0.1/end key"]);

    await assert.rejects(fetchPermitted(new URL("/other", base), init, only));
    assert.deepEqual(seen.splice(0), ["POST 127.0.0.1/other key"], "the refused address is never asked");

    await fetchPermitted(new URL("/other", base), init, () => {});
    assert.deepEqual(seen.splice(0), ["POST 127.0.0.1/other key", "GET localhost/end -"]);

    await assert.rejects(fetchPermitted(new URL("/loop", base), {}, only), /too many redirects/);
  } finally {
    server.close();
  }
});
