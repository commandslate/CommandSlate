import assert from "node:assert/strict";
import { test } from "node:test";

import { DataModel } from "@a2ui/web_core/v1_0";

import { copyPathContainers, installCopyOnWrite } from "./dataModelWrites.ts";

installCopyOnWrite();

test("a write leaves the value a subscriber was handed as it was, and the subscriber hears the new one", () => {
  const model = new DataModel({ chart: { range: "12h", series: { "12h": [{ v: 1 }] } } });
  const heard: unknown[] = [];
  const sub = model.subscribe("/chart", (v) => void heard.push(v));
  const before = sub.value as { range: string; series: Record<string, { v: number }[]> };
  model.set("/chart/range", "6h");
  model.set("/chart/series/12h/0/v", 2);
  assert.equal(before.range, "12h");
  assert.equal(before.series["12h"][0].v, 1);
  assert.deepEqual(model.get("/chart"), { range: "6h", series: { "12h": [{ v: 2 }] } });
  assert.deepEqual(heard.at(-1), { range: "6h", series: { "12h": [{ v: 2 }] } });
});

test("only the containers on the path are copied; siblings keep their identity", () => {
  const sibling = { keep: true };
  const model = { data: { a: { b: { c: 1 } }, other: sibling } as Record<string, unknown> };
  const root = model.data;
  const a = root.a;
  copyPathContainers(model, "/a/b/c");
  assert.notEqual(model.data, root);
  assert.notEqual(model.data.a, a);
  assert.equal(model.data.other, sibling);
  assert.deepEqual(model.data, { a: { b: { c: 1 } }, other: sibling });
});

test("a path through a missing or primitive segment, or a forbidden one, copies no further and leaves the write's own checks", () => {
  const model = new DataModel({ n: 3, list: [{ x: 1 }] });
  assert.throws(() => model.set("/n/x", 1));
  model.set("/list/0/x", 5);
  model.set("/fresh/deep", true);
  assert.deepEqual(model.get("/"), { n: 3, list: [{ x: 5 }], fresh: { deep: true } });
  assert.throws(() => model.set("/__proto__/polluted", 1));
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test("installing twice wraps the write once", () => {
  const set = DataModel.prototype.set;
  installCopyOnWrite();
  assert.equal(DataModel.prototype.set, set);
});
