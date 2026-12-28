import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request, type IncomingMessage } from "node:http";
import { request as tlsRequest } from "node:https";
import { networkInterfaces } from "node:os";
import type { TLSSocket } from "node:tls";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { Reply, ToolApproval } from "../../engine/wire.ts";
import type { RequestBody } from "../../shared/bridge.ts";
import { PHONE_PATHS } from "../../shared/phone.ts";
import { approvalToken, PhoneFeed, projectId, repoId } from "./feed.ts";
import { isPrivateAddress, makeIdentity } from "./lan.ts";
import { PhonePairing } from "./pairing.ts";
import { PhonesStore } from "./phonesStore.ts";
import { COOKIE, deviceName, startPhoneServer } from "./server.ts";

const NAME = "desk.tail1234.ts.net";
const DIR = "/data/workspaces/a";
const BASH: ToolApproval = { requestId: "0", tool: "Bash", input: { command: "make test" }, canRemember: true };

/** An engine with one space, an open thread, an archived one and one on another computer. */
function standInEngine() {
  const asked: RequestBody[] = [];
  const chat = { approvals: [BASH] as ToolApproval[], question: { requestId: "q", question: "Which?", multi: false, options: [{ label: "A" }, { label: "B" }], allowFreeText: false, kind: "question", askedAt: 0, timeoutSeconds: 60 } };
  const ask = async (body: RequestBody): Promise<Reply> => {
    asked.push(body);
    const said = (reply: object) => reply as Reply;
    switch (body.type) {
      case "workspaces":
        return said({ type: "workspaces", workspaces: [{ name: "a", label: "Alpha", workspaceDir: DIR, folders: [] }] });
      case "threads":
        return said({ type: "threads", workspaceDir: DIR, threads: [{ id: "t-1", title: "One" }, { id: "t-old", archivedAt: "2026-01-01" }, { id: "t-far", environmentId: "e-9" }] });
      case "threadList":
        return said({ type: "threadList", workspaceDir: DIR, rows: [{ id: "t-1", waitingOnYou: true, questions: 0, working: true }] });
      case "readThreadChat":
        return said({ type: "threadChat", threadId: "t-1", messages: [], more: false, live: true, working: true, provider: "claude", workspaceDir: DIR, ...chat });
      case "createThread":
        return said({ type: "thread", thread: { id: "t-new", title: body.title } });
      default:
        return said({ type: "ok" });
    }
  };
  return { asked, chat, ask };
}

async function started(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "phone-server-"));
  const pageDir = join(dir, "page");
  mkdirSync(pageDir);
  writeFileSync(join(pageDir, "index.html"), "<!doctype html>");
  writeFileSync(join(dir, "secret.txt"), "secret");
  const phones = new PhonesStore(dir);
  const pairing = new PhonePairing();
  const engine = standInEngine();
  const feed = new PhoneFeed();
  feed.connected(engine);
  const at = { address: NAME as string | null };
  const server = await startPhoneServer({ port: 0, address: () => at.address, pageDir, photosDir: join(dir, "photos"), phones, pairing, feed, changed: () => {} });
  t.after(async () => {
    feed.stop();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const open = (method: string, path: string, headers: Record<string, string | undefined> = {}, body?: string) =>
    new Promise<IncomingMessage>((done, fail) => {
      const all: Record<string, string> = {};
      const from = method === "POST" ? { Origin: `https://${NAME}`, "Content-Type": "application/json" } : {};
      for (const [name, value] of Object.entries({ Host: NAME, ...from, ...headers })) if (value !== undefined) all[name] = value;
      request({ host: "127.0.0.1", port: server.port, method, path, headers: all, setHost: false }, done).on("error", fail).end(body);
    });
  const call = async (method: string, path: string, headers?: Record<string, string | undefined>, body?: string) => {
    const response = await open(method, path, headers, body);
    let text = "";
    for await (const part of response) text += String(part);
    return { status: response.statusCode!, headers: response.headers, text };
  };
  const post = (path: string, body: unknown, cookie?: string, headers: Record<string, string | undefined> = {}) => call("POST", path, { ...(cookie ? { Cookie: cookie } : {}), ...headers }, JSON.stringify(body));
  /** A paired phone's cookie, without the ceremony. */
  const pair = () => {
    const { id, cookie } = phones.add("test");
    return { id, cookie: `${COOKIE}=${cookie}` };
  };
  return { at, server, phones, pairing, engine, feed, open, call, post, pair };
}

const REPLY = { verb: "reply", thread: "t-1", text: "go on" };

test("it binds 127.0.0.1 and nothing else", async () => {
  for (const host of ["0.0.0.0", "::", "::1", "localhost", "100.100.1.1"])
    await assert.rejects(startPhoneServer({ host, port: 0 } as Parameters<typeof startPhoneServer>[0]), /127\.0\.0\.1 only/);
});

test("only the tailnet name is answered, on every path", async (t) => {
  const { at, server, call, post, pair } = await started(t);
  const { cookie } = pair();
  for (const Host of [undefined, "", "evil.example", `127.0.0.1:${server.port}`, `localhost:${server.port}`, `${NAME}:8443`, `${NAME}.evil.example`, "desk"]) {
    // A request with no Host at all is Node's own 400.
    const refused = Host === undefined ? 400 : 421;
    assert.equal((await call("GET", "/", { Host })).status, refused, `GET ${Host}`);
    assert.equal((await post(PHONE_PATHS.act, REPLY, cookie, { Host })).status, refused, `POST ${Host}`);
  }
  assert.equal((await call("GET", "/")).status, 200);
  assert.equal((await call("GET", "/", { Host: NAME.toUpperCase() })).status, 200);
  assert.equal((await call("GET", "/", { "Tailscale-Funnel-Request": "?1" })).status, 403, "the internet");
  at.address = null;
  assert.equal((await call("GET", "/")).status, 421, "nothing is answered while the address is not known");
});

test("another site's page can ask nothing, with the phone's cookie or without", async (t) => {
  const { post, call, pair, engine } = await started(t);
  const { cookie } = pair();
  for (const Origin of [undefined, "null", "https://evil.example", `http://${NAME}`, `https://${NAME}:8443`, `https://${NAME}.evil.example`])
    for (const path of Object.values(PHONE_PATHS)) assert.equal((await post(path, REPLY, cookie, { Origin })).status, 403, `${path} from ${Origin}`);
  assert.equal((await post(PHONE_PATHS.act, REPLY, cookie, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await call("GET", PHONE_PATHS.act, { Cookie: cookie })).status, 405);
  assert.equal((await call("OPTIONS", PHONE_PATHS.act)).status, 405);
  assert.ok(!engine.asked.some((a) => a.type === "queueTurn"));
  const good = await post(PHONE_PATHS.act, REPLY, cookie);
  assert.equal(good.status, 200);
  assert.equal(good.headers["access-control-allow-origin"], undefined);
});

test("the page is its own files alone, under a policy that runs no inline script", async (t) => {
  const { call } = await started(t);
  const page = await call("GET", "/");
  const policy = String(page.headers["content-security-policy"]);
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /frame-ancestors 'none'/);
  assert.doesNotMatch(policy, /unsafe|https:|\*/);
  for (const path of ["/../secret.txt", "/%2e%2e/secret.txt", "/..%5csecret.txt", "/.hidden"]) assert.equal((await call("GET", path)).status, 404, path);
});

test("a phone pairs by code, digits and the operator's yes, into a cookie no script reads", async (t) => {
  const { post, pairing, phones } = await started(t);
  const code = pairing.start();
  assert.equal((await post(PHONE_PATHS.begin, { code: "0".repeat(64) })).status, 403);
  const begun = JSON.parse((await post(PHONE_PATHS.begin, { code }, undefined, { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Version/26.0 Mobile Safari/604.1", "Tailscale-User-Login": "me@example.com" })).text);
  const { request: shown } = pairing.view()!;
  assert.deepEqual([shown!.digits, shown!.device, shown!.user], [begun.digits, "iPhone, Safari", "me@example.com"]);
  assert.equal((await post(PHONE_PATHS.begin, { code })).status, 403, "the code is spent");

  const waiting = await post(PHONE_PATHS.wait, { claim: begun.claim });
  assert.equal(waiting.headers["set-cookie"], undefined, "no key before the yes");
  assert.equal(phones.list().length, 0);
  pairing.answer(shown!.id, true);
  const paired = await post(PHONE_PATHS.wait, { claim: begun.claim });
  const [cookie] = paired.headers["set-cookie"]!;
  assert.match(cookie!, /^__Host-cs-phone=[0-9a-f]{16}\.[0-9a-f]{64}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000$/);
  assert.equal((await post(PHONE_PATHS.wait, { claim: begun.claim })).status, 403, "handed over once");
  assert.equal((await post(PHONE_PATHS.act, REPLY, cookie!.split(";")[0])).status, 200);
});

test("guessing is cut off, for codes and for keys", async (t) => {
  const { post, pair } = await started(t);
  const { cookie } = pair();
  let last = 0;
  for (let i = 0; i < 61; i++) last = (await post(PHONE_PATHS.act, REPLY, `${COOKIE}=x.${i}`)).status;
  assert.equal(last, 429);
  assert.equal((await post(PHONE_PATHS.begin, { code: "x" })).status, 429);
  assert.equal((await post(PHONE_PATHS.act, REPLY, cookie)).status, 200, "a paired phone is not held up");
});

test("an unpaired browser reaches nothing", async (t) => {
  const { post, engine } = await started(t);
  const before = engine.asked.length;
  for (const path of [PHONE_PATHS.act, PHONE_PATHS.live]) assert.equal((await post(path, REPLY)).status, 401, path);
  assert.equal(engine.asked.length, before);
});

test("revoking a phone ends its live page at once, and only its own", async (t) => {
  const { open, post, pair, phones, server } = await started(t);
  const [one, two] = [pair(), pair()];
  const live = (cookie: string) => open("POST", PHONE_PATHS.live, { Cookie: cookie }, "{}");
  const [first, second] = [await live(one.cookie), await live(two.cookie)];
  assert.ok(server.connected(one.id));
  let heard = "";
  const ended = new Promise<void>((done) => first.on("data", (part) => (heard += String(part))).on("end", done));
  let others = false;
  second.on("end", () => (others = true)).resume();

  phones.revoke(one.id);
  server.cut(one.id);
  await ended;
  assert.match(heard, /event: threads\n[^\n]*"title":"One"|event: revoked/);
  assert.match(heard, /event: revoked\n/);
  assert.equal(server.connected(one.id), false);
  assert.ok(server.connected(two.id) && !others);
  assert.equal((await post(PHONE_PATHS.act, REPLY, one.cookie)).status, 401);
  second.destroy();
});

test("what is not on the list is refused before the engine hears of it", async (t) => {
  const { post, pair, engine } = await started(t);
  const { cookie } = pair();
  const before = engine.asked.length;
  const requestId = approvalToken(BASH);
  for (const body of [
    { verb: "setSettings", values: {} },
    { verb: "open", thread: "t-1" },
    { verb: "approve", thread: "t-1", requestId, allow: true, remember: true },
    { ...REPLY, level: "full" },
    { ...REPLY, text: "/permissions" },
  ])
    assert.equal((await post(PHONE_PATHS.act, body, cookie)).status, 403, JSON.stringify(body));
  assert.equal(engine.asked.length, before);
});

test("a phone reaches only the threads it is listed", async (t) => {
  const { post, pair, engine } = await started(t);
  const { cookie } = pair();
  for (const thread of ["t-old", "t-far", "t-none"]) assert.equal((await post(PHONE_PATHS.act, { ...REPLY, thread }, cookie)).status, 409, thread);
  assert.ok(!engine.asked.some((a) => a.type === "queueTurn"));
});

test("a yes counts for the command that was shown, and never for good", async (t) => {
  const { post, pair, engine } = await started(t);
  const { cookie } = pair();
  const yes = { verb: "approve", thread: "t-1", requestId: approvalToken(BASH), allow: true };
  // Another command now waits under the same id.
  engine.chat.approvals = [{ ...BASH, input: { command: "rm -rf build" } }];
  assert.equal((await post(PHONE_PATHS.act, yes, cookie)).status, 409);
  engine.chat.approvals = [BASH];
  assert.equal((await post(PHONE_PATHS.act, yes, cookie)).status, 200);
  assert.deepEqual(engine.asked.filter((a) => a.type === "answerApproval"), [{ type: "answerApproval", workspaceDir: DIR, threadId: "t-1", requestId: "0", allow: true }]);
});

test("a question takes only what it offers", async (t) => {
  const { post, pair, engine } = await started(t);
  const { cookie } = pair();
  const answer = { verb: "answer", thread: "t-1", requestId: "q" };
  for (const given of [{ selected: ["C"] }, { selected: ["A", "B"] }, { selected: ["A"], freeText: "more" }, { requestId: "q-old", selected: ["A"] }])
    assert.equal((await post(PHONE_PATHS.act, { ...answer, ...given }, cookie)).status, 409, JSON.stringify(given));
  assert.equal((await post(PHONE_PATHS.act, { ...answer, selected: ["A"] }, cookie)).status, 200);
  assert.equal(engine.asked.filter((a) => a.type === "answerQuestion").length, 1);
});

test("a phone is named by its browser's own words", () => {
  assert.equal(deviceName("Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 Chrome/156.0.0.0 Mobile Safari/537.36"), "Android, Chrome");
  assert.equal(deviceName("<script>"), "");
  assert.equal(deviceName(undefined), "");
});

test("the local network's listener binds one private address and nothing else", async (t) => {
  const { server } = await started(t);
  for (const host of ["", "0.0.0.0", "::", "::1", "127.0.0.1", "localhost", "8.8.8.8", "100.100.1.1", "169.254.1.1"]) await assert.rejects(server.listenLan(host, 0, makeIdentity()), /one private address only/, host);
});

test("on the local network it shows the pinned certificate, serves no page, and makes every check against its own address", async (t) => {
  const host = Object.values(networkInterfaces())
    .flat()
    .find((at) => at && !at.internal && isPrivateAddress(at.address))?.address;
  if (!host) return t.skip("this computer is on no private network");
  const { server, pair, engine, phones, pairing } = await started(t);
  const identity = makeIdentity();
  const lan = await server.listenLan(host, 0, identity);
  const AT = `${host}:${lan.port}`;
  const shown: string[] = [];
  const call = (method: string, path: string, headers: Record<string, string | undefined> = {}, body?: string) =>
    new Promise<{ status: number; text: string; setCookie?: string[] }>((done, fail) => {
      const all: Record<string, string> = {};
      const from = method === "POST" ? { Origin: `https://${AT}`, "Content-Type": "application/json" } : {};
      for (const [name, value] of Object.entries({ Host: AT, ...from, ...headers })) if (value !== undefined) all[name] = value;
      // As the phone app does it: no authority is asked, the certificate itself is compared.
      tlsRequest({ host, port: lan.port, method, path, headers: all, setHost: false, rejectUnauthorized: false, agent: false }, (response) => {
        shown.push((response.socket as TLSSocket).getPeerCertificate().fingerprint256.replaceAll(":", "").toLowerCase());
        let text = "";
        response.on("data", (part) => (text += String(part))).on("end", () => done({ status: response.statusCode!, text, setCookie: response.headers["set-cookie"] }));
      })
        .on("error", fail)
        .end(body);
    });
  const post = (path: string, body: unknown, cookie?: string, headers: Record<string, string | undefined> = {}) => call("POST", path, { ...(cookie ? { Cookie: cookie } : {}), ...headers }, JSON.stringify(body));
  const { cookie } = pair();

  assert.equal((await call("GET", "/")).status, 404, "no page: a browser cannot check the pin");
  assert.equal((await call("GET", "/index.html")).status, 404);
  assert.equal((await call("GET", PHONE_PATHS.act)).status, 405);
  for (const Host of ["", "evil.example", NAME, host, `${host}:${lan.port + 1}`, `127.0.0.1:${lan.port}`, `localhost:${lan.port}`]) assert.equal((await post(PHONE_PATHS.act, REPLY, cookie, { Host })).status, 421, `Host ${Host}`);
  for (const Origin of [undefined, "null", "https://evil.example", `http://${AT}`, `https://${NAME}`, `https://${host}`]) assert.equal((await post(PHONE_PATHS.act, REPLY, cookie, { Origin })).status, 403, `Origin ${Origin}`);
  assert.equal((await post(PHONE_PATHS.act, REPLY)).status, 401, "unpaired");
  assert.equal((await post(PHONE_PATHS.act, REPLY, cookie, { "Tailscale-Funnel-Request": "?1" })).status, 403);
  assert.equal(engine.asked.filter((asked) => asked.type === "queueTurn").length, 0, "nothing refused reached the engine");

  assert.equal((await post(PHONE_PATHS.act, REPLY, cookie)).status, 200);
  assert.equal(engine.asked.filter((asked) => asked.type === "queueTurn").length, 1);
  assert.equal((await post(PHONE_PATHS.act, { verb: "reply", thread: "t-1", text: "go", always: true }, cookie)).status, 403, "the same allow-list");

  // A phone pairs this way as it does the other, and the tailnet's sign-in is not taken from a header anyone can write.
  const code = pairing.start();
  const begun = await post(PHONE_PATHS.begin, { code }, undefined, { "Tailscale-User-Login": "someone@example.com", "User-Agent": "CommandSlateMobile (iPhone)" });
  assert.equal(begun.status, 200);
  const asking = pairing.view()!.request!;
  assert.deepEqual([asking.device, asking.user], ["iPhone", undefined]);
  pairing.answer(asking.id, true);
  const paired = await post(PHONE_PATHS.wait, { claim: (JSON.parse(begun.text) as { claim: string }).claim });
  assert.equal(paired.status, 200);
  assert.match(paired.setCookie![0]!, new RegExp(`^${COOKIE}=[^;]+; Path=/; HttpOnly; Secure; SameSite=Strict`));
  assert.equal((await post(PHONE_PATHS.act, REPLY, paired.setCookie![0]!.split(";")[0])).status, 200);

  assert.ok(shown.length > 0 && shown.every((print) => print === identity.pin), "every answer came under the pinned certificate");
  assert.equal(phones.list().length, 2);

  // The tailnet's listener does not answer to the local address.
  const viaLoopback = await new Promise<number>((done, fail) => {
    request({ host: "127.0.0.1", port: server.port, method: "GET", path: "/", headers: { Host: AT }, setHost: false }, (r) => (r.resume(), done(r.statusCode!)))
      .on("error", fail)
      .end();
  });
  assert.equal(viaLoopback, 421);

  await lan.close();
  await assert.rejects(call("GET", "/"), "closed");
});
test("a paired phone starts a thread only in a project the list names, and the engine is told where by the server", async (t) => {
  const { post, pair, engine } = await started(t);
  const { cookie } = pair();
  const made = () => engine.asked.filter((a) => a.type === "createThread");
  assert.equal((await post(PHONE_PATHS.act, { verb: "start", project: projectId(DIR), text: "fix it" })).status, 401, "no cookie");
  for (const project of [DIR, "a", projectId("/etc"), projectId(`${DIR}/..`)]) assert.equal((await post(PHONE_PATHS.act, { verb: "start", project, text: "fix it" }, cookie)).status, 409, project);
  assert.equal((await post(PHONE_PATHS.act, { verb: "start", project: projectId(DIR), text: "fix it", workspaceDir: "/etc" }, cookie)).status, 403);
  assert.equal((await post(PHONE_PATHS.act, { verb: "start", project: projectId(DIR), text: "/permissions" }, cookie)).status, 403);
  assert.equal(made().length, 0);
  const good = await post(PHONE_PATHS.act, { verb: "start", project: projectId(DIR), text: "fix it" }, cookie);
  assert.equal(good.status, 200);
  assert.deepEqual(JSON.parse(good.text), { thread: "t-new" });
  assert.deepEqual(made(), [{ type: "createThread", workspaceDir: DIR, title: "fix it", provisionalTitle: true }]);
  assert.deepEqual(engine.asked.filter((a) => a.type === "queueTurn"), [{ type: "queueTurn", workspaceDir: DIR, threadId: "t-new", text: "fix it" }]);
});

test("a start asked again before the phone heard back is the same thread, and a later one is another", async (t) => {
  const { post, pair, engine, server } = await started(t);
  const { cookie } = pair();
  const ask = engine.ask;
  let made = 0;
  let go = () => {};
  engine.ask = async (body) => {
    if (body.type !== "createThread") return ask(body);
    const n = ++made;
    await new Promise<void>((done) => (go = done));
    return { type: "thread", thread: { id: `t-${n}`, title: "x" } } as unknown as Reply;
  };
  const until = async (is: () => boolean) => {
    for (let n = 0; n < 200 && !is(); n++) await new Promise((done) => setTimeout(done, 10));
    assert.ok(is());
  };
  const body = { verb: "start", project: projectId(DIR), text: "fix it" };
  const giveUp = () => {
    const sent = request({ host: "127.0.0.1", port: server.port, method: "POST", path: PHONE_PATHS.act, headers: { Host: NAME, Origin: `https://${NAME}`, "Content-Type": "application/json", Cookie: cookie }, setHost: false });
    sent.on("error", () => {});
    sent.end(JSON.stringify(body));
    return sent;
  };
  // Asked again while the first is still being made.
  const first = giveUp();
  await until(() => made === 1);
  first.destroy();
  const again = post(PHONE_PATHS.act, body, cookie);
  await new Promise((done) => setTimeout(done, 50));
  go();
  assert.deepEqual(JSON.parse((await again).text), { thread: "t-1" });
  // Heard, so the same words are a new thread; this one is made after its phone gave up, and still told of.
  const second = giveUp();
  await until(() => made === 2);
  second.destroy();
  await new Promise((done) => setTimeout(done, 50));
  go();
  await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual(JSON.parse((await post(PHONE_PATHS.act, body, cookie)).text), { thread: "t-2" });
  assert.equal(made, 2);
});

test("a command goes only when the chat offers it, and a reply refers only to threads the phone is listed", async (t) => {
  const { post, pair, engine } = await started(t);
  const { cookie } = pair();
  const sent = () => engine.asked.filter((a) => a.type === "queueTurn");
  assert.equal((await post(PHONE_PATHS.act, { verb: "reply", thread: "t-1", text: "/compact" }, cookie)).status, 409, "not offered");
  Object.assign(engine.chat, { slashCommands: ["compact", "model"] });
  assert.equal((await post(PHONE_PATHS.act, { verb: "reply", thread: "t-1", text: "/model opus" }, cookie)).status, 403, "kept on the computer though offered");
  assert.equal((await post(PHONE_PATHS.act, { verb: "reply", thread: "t-1", text: "/review" }, cookie)).status, 409, "another command");
  for (const refs of [["t-old"], ["t-far"], ["t-nope"], ["t-1"]]) assert.equal((await post(PHONE_PATHS.act, { verb: "reply", thread: "t-1", text: "hi", refs }, cookie)).status, 409, refs[0]);
  assert.equal(sent().length, 0);
  assert.equal((await post(PHONE_PATHS.act, { verb: "reply", thread: "t-1", text: "/compact now" }, cookie)).status, 200);
  assert.deepEqual(sent(), [{ type: "queueTurn", workspaceDir: DIR, threadId: "t-1", text: "/compact now" }]);
});

test("a picture is bytes only, is its sender's alone, and goes once", async (t) => {
  const { post, pair, engine } = await started(t);
  const { cookie } = pair();
  const other = pair().cookie;
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]).toString("base64");
  assert.equal((await post(PHONE_PATHS.act, { verb: "photo", data: jpeg })).status, 401, "unpaired");
  assert.equal((await post(PHONE_PATHS.act, { verb: "photo", data: Buffer.from("#!/bin/sh\nrm -rf ~").toString("base64") }, cookie)).status, 403, "not a picture");
  assert.equal((await post(PHONE_PATHS.act, { verb: "photo", data: jpeg, name: "../../x.sh" }, cookie)).status, 403, "names nothing");
  const kept = await post(PHONE_PATHS.act, { verb: "photo", data: jpeg }, cookie);
  assert.equal(kept.status, 200);
  const { photo } = JSON.parse(kept.text) as { photo: string };
  assert.match(photo, /^[0-9a-f]{32}$/);
  const reply = { verb: "reply", thread: "t-1", text: "see this" };
  assert.equal((await post(PHONE_PATHS.act, { ...reply, photos: ["../secret.txt"] }, cookie)).status, 403, "a path");
  assert.equal((await post(PHONE_PATHS.act, { ...reply, attachments: ["C:\\secret.txt"] }, cookie)).status, 403);
  assert.equal((await post(PHONE_PATHS.act, { ...reply, photos: ["0".repeat(32)] }, cookie)).status, 409, "never sent");
  assert.equal((await post(PHONE_PATHS.act, { ...reply, photos: [photo] }, other)).status, 409, "another phone's");
  assert.equal(engine.asked.filter((a) => a.type === "queueTurn").length, 0);
  assert.equal((await post(PHONE_PATHS.act, { ...reply, photos: [photo] }, cookie)).status, 200);
  const sent = engine.asked.filter((a) => a.type === "queueTurn") as { attachments?: string[] }[];
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.attachments![0]!, new RegExp(`photos[\\\\/]phone-${photo}\\.jpg$`));
  assert.equal((await post(PHONE_PATHS.act, { ...reply, photos: [photo] }, cookie)).status, 409, "spent");
});

test("a phone's model and repos are only ones the computer lists, and its access is never its to set", async (t) => {
  const { post, pair, engine, feed } = await started(t);
  const { cookie } = pair();
  const ask = engine.ask;
  const space = { name: "a", label: "Alpha", workspaceDir: DIR, folders: ["/code/api", "/code/web"], missing: ["/code/web"] };
  engine.ask = async (body) => {
    if (body.type === "workspaces") return { type: "workspaces", workspaces: [space] } as unknown as Reply;
    if (body.type === "providers") return { type: "providers", providers: [{ id: "claude", name: "Claude Code", installed: true, models: [{ id: "opus", name: "Opus", primary: true }], efforts: ["low", "high"] }, { id: "codex", name: "Codex", installed: false, models: [{ id: "gpt", name: "GPT", primary: true }], efforts: [] }] } as unknown as Reply;
    if (body.type === "threadTuning" || body.type === "setThreadTuning") engine.asked.push(body);
    if (body.type === "threadTuning" || body.type === "setThreadTuning") return { type: "tuning", provider: "claude", model: (body as { model?: string }).model ?? "opus", picked: true } as unknown as Reply;
    return ask(body);
  };
  feed.connected(engine);
  const start = { verb: "start", project: projectId(DIR), text: "fix it" };
  const api = repoId("/code/api");
  const refusedAt = async (body: object) => (await post(PHONE_PATHS.act, body, cookie)).status;
  assert.equal(await refusedAt({ ...start, model: "opus" }), 403, "a model with no agent");
  assert.equal(await refusedAt({ ...start, agent: "claude", model: "--dangerously-skip-permissions" }), 403);
  assert.equal(await refusedAt({ ...start, agent: "claude", model: "gpt" }), 409, "another agent's model");
  assert.equal(await refusedAt({ ...start, agent: "codex", model: "gpt" }), 409, "not installed");
  assert.equal(await refusedAt({ ...start, agent: "claude", effort: "max" }), 409);
  assert.equal(await refusedAt({ ...start, repos: ["/code/api"] }), 403, "a path");
  assert.equal(await refusedAt({ ...start, repos: [repoId("/etc")] }), 409, "not the project's");
  assert.equal(await refusedAt({ ...start, repos: [repoId("/code/web")] }), 409, "not on disk");
  for (const extra of ["access", "permissionMode", "provider", "branch"]) assert.equal(await refusedAt({ ...start, [extra]: "x" }), 403, extra);
  assert.equal(engine.asked.filter((a) => a.type === "createThread").length, 0);
  assert.equal(await refusedAt({ ...start, agent: "claude", model: "opus", effort: "high", repos: [api] }), 200);
  assert.deepEqual(engine.asked.filter((a) => a.type === "createThread"), [{ type: "createThread", workspaceDir: DIR, title: "fix it", provisionalTitle: true, provider: "claude", repos: ["/code/api"] }]);
  assert.deepEqual(engine.asked.filter((a) => a.type === "setThreadTuning"), [{ type: "setThreadTuning", workspaceDir: DIR, threadId: "t-new", provider: "claude", model: "opus", effort: "high" }]);
  assert.equal(await refusedAt({ verb: "tune", thread: "t-1", model: "gpt" }), 409);
  assert.equal(await refusedAt({ verb: "tune", thread: "t-1", boost: true }), 409, "an extra the agent does not have");
  assert.equal(await refusedAt({ verb: "tune", thread: "t-1", boost: "yes" }), 403);
  for (const extra of ["provider", "access"]) assert.equal(await refusedAt({ verb: "tune", thread: "t-1", model: "opus", [extra]: "codex" }), 403, extra);
  // Another agent is named by its id, and only one installed here that lists the model.
  assert.equal(await refusedAt({ verb: "tune", thread: "t-1", model: "opus", agent: "codex" }), 409, "an agent without that model");
  assert.equal(await refusedAt({ verb: "tune", thread: "t-1", agent: "nobody" }), 409, "an agent not installed");
  const tuned = await post(PHONE_PATHS.act, { verb: "tune", thread: "t-1", model: "opus" }, cookie);
  assert.deepEqual(JSON.parse(tuned.text), { tuning: { agent: "claude", model: "opus" } });
});
