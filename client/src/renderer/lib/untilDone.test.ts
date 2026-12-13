import assert from "node:assert/strict";
import { test } from "node:test";

import { untilDone } from "./untilDone.ts";

test("a rebase that fails frees the toast's action, so the same toast retries it", async () => {
  const outcomes = [false, true];
  let runs = 0;
  const rebase = untilDone(async () => {
    runs++;
    return outcomes.shift()!;
  });
  await rebase();
  assert.equal(runs, 1);
  await rebase();
  assert.equal(runs, 2, "the failure reset the guard");
  await rebase();
  assert.equal(runs, 2, "once done it never runs again");
});

test("a rebase that throws frees the action too", async () => {
  let runs = 0;
  const rebase = untilDone(async () => {
    runs++;
    if (runs === 1) throw new Error("git refused");
    return true;
  });
  await assert.rejects(rebase(), /git refused/);
  await rebase();
  assert.equal(runs, 2);
});

test("a second click while the rebase runs does nothing", async () => {
  let runs = 0;
  let finish: (ok: boolean) => void = () => undefined;
  const rebase = untilDone(() => {
    runs++;
    return new Promise<boolean>((done) => (finish = done));
  });
  const first = rebase();
  await rebase();
  assert.equal(runs, 1);
  finish(true);
  await first;
  await rebase();
  assert.equal(runs, 1);
});
