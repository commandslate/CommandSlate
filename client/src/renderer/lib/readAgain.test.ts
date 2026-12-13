import assert from "node:assert/strict";
import { test } from "node:test";

import { readAgain } from "./readAgain.ts";

/** A read the test finishes by hand, recording what each pass was asked. */
function reads() {
  const passes: boolean[] = [];
  const finish: (() => void)[] = [];
  const read = (all: boolean) =>
    new Promise<void>((done) => {
      passes.push(all);
      finish.push(done);
    });
  return { passes, finish, read };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

test("a request that arrives mid-read is read again once that read ends, not dropped", async () => {
  const gate = readAgain<boolean>((was, asked) => was || asked);
  const { passes, finish, read } = reads();
  const tick = gate(read, false);
  const moved = gate(read, true);
  assert.deepEqual(passes, [false], "one read at a time");
  finish[0]!();
  await settle();
  assert.deepEqual(passes, [false, true], "the request's full read follows");
  finish[1]!();
  await Promise.all([tick, moved]);
  assert.deepEqual(passes, [false, true]);
});

test("many asks during one read fold into one more, full if any wanted it", async () => {
  const gate = readAgain<boolean>((was, asked) => was || asked);
  const { passes, finish, read } = reads();
  void gate(read, false);
  void gate(read, false);
  void gate(read, true);
  void gate(read, false);
  finish[0]!();
  await settle();
  assert.deepEqual(passes, [false, true]);
  finish[1]!();
  await settle();
  assert.deepEqual(passes, [false, true], "nothing more was asked");
});

test("a queued call settles when the read run again ends, and shares its failure", async () => {
  const gate = readAgain<boolean>((was, asked) => was || asked);
  const { finish, read } = reads();
  const settled: string[] = [];
  const first = gate(read, false).then(() => settled.push("first"));
  const queued = gate(read, true).then(() => settled.push("queued"));
  finish[0]!();
  await first;
  await settle();
  assert.deepEqual(settled, ["first"], "the queued call waits for the read run again");
  finish[1]!();
  await queued;
  assert.deepEqual(settled, ["first", "queued"]);

  const failing = async () => {
    await settle();
    throw new Error("host down");
  };
  const { finish: hold, read: slow } = reads();
  const ahead = gate(slow, false);
  const behind = gate(failing, true);
  const alsoBehind = gate(failing, false);
  hold[0]!();
  await ahead;
  await assert.rejects(behind, /host down/);
  await assert.rejects(alsoBehind, /host down/);
});

test("a read that fails still frees the gate and runs the one asked for meanwhile", async () => {
  const gate = readAgain<boolean>((was, asked) => was || asked);
  const passes: boolean[] = [];
  let fail = true;
  const read = async (all: boolean) => {
    passes.push(all);
    await settle();
    if (fail) {
      fail = false;
      throw new Error("host down");
    }
  };
  const first = gate(read, false);
  void gate(read, true);
  await assert.rejects(first, /host down/);
  await settle();
  await settle();
  assert.deepEqual(passes, [false, true]);
  await gate(read, false);
  assert.deepEqual(passes, [false, true, false], "free again afterwards");
});
