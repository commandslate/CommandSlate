import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { MAX_WRONG, PAIRING_MS, PhonePairing } from "./pairing.ts";
import { PHONE_IDLE_MS, PhonesStore } from "./phonesStore.ts";

function clocked() {
  const clock = { t: 1_000_000 };
  return { clock, pairing: new PhonePairing(() => clock.t) };
}

test("both screens show the same six digits, and only the operator's yes pairs", () => {
  const { pairing } = clocked();
  const begun = pairing.begin(pairing.start(), "iPhone, Safari")!;
  assert.match(begun.digits, /^\d{6}$/);
  const { request, code } = pairing.view()!;
  assert.equal(request!.digits, begun.digits);
  assert.equal(code, undefined, "a used code is shown no more");
  assert.deepEqual(pairing.collect(begun.claim), { state: "waiting" });
  assert.equal(pairing.answer("another", true), false);
  assert.ok(pairing.answer(request!.id, true));
  assert.deepEqual(pairing.collect("f".repeat(64)), { state: "gone" }, "another's claim");
  assert.deepEqual(pairing.collect(begun.claim), { state: "approved", device: "iPhone, Safari" });
  assert.deepEqual(pairing.collect(begun.claim), { state: "gone" }, "one yes makes one key");
});

test("a code works once, and a no is a no", () => {
  const { pairing } = clocked();
  const code = pairing.start();
  const begun = pairing.begin(code, "first")!;
  assert.equal(pairing.begin(code, "second"), null);
  const { id } = pairing.view()!.request!;
  assert.ok(pairing.answer(id, false));
  assert.equal(pairing.answer(id, true), false, "a no cannot be turned into a yes");
  assert.deepEqual(pairing.collect(begun.claim), { state: "refused" });
  assert.equal(pairing.begin(code, "third"), null);
});

test("a code expires, before it is used and while its phone waits", () => {
  const { clock, pairing } = clocked();
  const code = pairing.start();
  clock.t += PAIRING_MS;
  assert.equal(pairing.begin(code, "late"), null);
  assert.equal(pairing.view(), null);

  const begun = pairing.begin(pairing.start(), "slow")!;
  const { id } = pairing.view()!.request!;
  clock.t += PAIRING_MS;
  assert.equal(pairing.answer(id, true), false);
  assert.deepEqual(pairing.collect(begun.claim), { state: "gone" });
});

test("wrong codes close the pairing, the right one included", () => {
  const { pairing } = clocked();
  const code = pairing.start();
  for (let i = 0; i < MAX_WRONG; i++) assert.equal(pairing.begin("0".repeat(64), "guesser"), null);
  assert.equal(pairing.begin(code, "phone"), null);
  assert.equal(pairing.view(), null);
  assert.equal(new PhonePairing().begin("", "nobody asked"), null);
});

function stored(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "phones-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const clock = { t: 1_000_000 };
  return { dir, clock, open: () => new PhonesStore(dir, () => clock.t) };
}

test("the computer keeps a key's hash alone, in a file of the operator's own", (t) => {
  const { dir, open } = stored(t);
  const { id, cookie } = open().add("iPhone, Safari");
  const file = join(dir, "phone", "phones.json");
  const key = cookie.split(".")[1]!;
  assert.ok(!readFileSync(file, "utf8").includes(key));
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  const again = open();
  assert.equal(again.signIn(cookie)?.id, id);
  for (const wrong of [undefined, "", id, `${id}.`, `${id}.${"0".repeat(64)}`, `other.${key}`, `${cookie}.x`]) assert.equal(again.signIn(wrong), null, String(wrong));
});

test("a revoked phone's key works no more, and the others' do", (t) => {
  const { open } = stored(t);
  const store = open();
  const [one, two] = [store.add("one"), store.add("two")];
  assert.ok(store.revoke(one.id));
  assert.equal(store.signIn(one.cookie), null);
  assert.ok(store.signIn(two.cookie));
  assert.equal(open().signIn(one.cookie), null, "after a restart too");
});

test("a phone unused for 30 days pairs again; a use starts the days over", (t) => {
  const { clock, open } = stored(t);
  const store = open();
  const { id, cookie } = store.add("phone");
  clock.t += PHONE_IDLE_MS;
  assert.ok(store.signIn(cookie), "on the last of them");
  clock.t += PHONE_IDLE_MS;
  assert.ok(open().signIn(cookie), "the use was kept");
  clock.t += PHONE_IDLE_MS + 1;
  const later = open();
  assert.equal(later.signIn(cookie), null);
  assert.deepEqual(later.list(), []);
  assert.deepEqual(later.dropIdle(), [id]);
});
