import assert from "node:assert/strict";
import { test } from "node:test";

import type { Automation } from "../../../engine/wire.ts";
import { draftOf, idFor, problem, whenOf, withSaved, without } from "./automationDraft.ts";

const auto = (id: string, when: Record<string, unknown>, extra: Partial<Automation> = {}): Automation => ({ id, name: id, prompt: "p", when, ...extra });

test("each kind of when comes back as it was saved", () => {
  for (const when of [
    { every: "weekdays", at: "09:00" },
    { every: "daily", at: "18:30" },
    { every: "weekly", day: "fri", at: "17:00" },
    { every: "hourly", at: ":15" },
    { cron: "30 8 * * 1-5" },
    { on: "thread.finished" },
    { on: "file.changed", path: "SPEC.md" },
    { on: "bot.trigger", source: "issues" },
    { on: "webhook" },
  ]) {
    assert.deepEqual(whenOf(draftOf(auto("a", when))), when);
  }
});

test("a new automation starts on weekdays at nine", () => {
  const d = draftOf();
  assert.deepEqual(whenOf(d), { every: "weekdays", at: "09:00" });
  assert.equal(problem(d), "Give it a name.");
});

test("a draft is refused for what is missing or malformed", () => {
  const d = { ...draftOf(), name: "Triage", prompt: "Triage." };
  assert.equal(problem(d), null);
  assert.ok(problem({ ...d, prompt: " " }));
  assert.ok(problem({ ...d, at: "25:00" }));
  assert.ok(problem({ ...d, every: "hourly", minute: "60" }));
  assert.ok(problem({ ...d, kind: "cron", cron: "* * *" }));
  assert.ok(problem({ ...d, kind: "event", on: "file.changed", path: "" }));
  assert.equal(problem({ ...d, kind: "event", on: "check.failed" }), null);
});

test("a new one is added with an id from its name, an edited one replaced in place", () => {
  const list = [auto("triage", { every: "daily" }, { nextMs: 5, paused: true })];
  const added = withSaved(list, { ...draftOf(), name: "Triage", prompt: "Again." });
  assert.deepEqual(added.map((a) => a.id), ["triage", "triage-2"]);
  assert.equal(added[0]!.nextMs, undefined, "only what team.json keeps is sent");
  assert.equal(added[0]!.paused, true);
  const edited = withSaved(list, { ...draftOf(list[0]), name: "Morning" });
  assert.deepEqual(edited.map((a) => [a.id, a.name]), [["triage", "Morning"]]);
  assert.deepEqual(without(added, "triage").map((a) => a.id), ["triage-2"]);
});

test("an id is letters, digits and dashes, never empty", () => {
  assert.equal(idFor("Fix CI!", []), "fix-ci");
  assert.equal(idFor("???", []), "automation");
});
