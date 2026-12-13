import assert from "node:assert/strict";
import { test } from "node:test";

import { avatarHue, initials, keyValueRows, timelineRows, timelineTime } from "./display.ts";

test("initials are the first letters of the first and last words", () => {
  assert.equal(initials("Ada Lovelace"), "AL");
  assert.equal(initials("  grace  brewster murray hopper "), "GH");
  assert.equal(initials("deploy-bot"), "DB");
  assert.equal(initials("cher"), "C");
  assert.equal(initials("émile zola"), "ÉZ");
  assert.equal(initials(""), "");
});

test("a name always gets the same of the eight hues", () => {
  assert.equal(avatarHue("Ada Lovelace"), avatarHue(" ada lovelace "));
  for (const name of ["", "a", "Ada", "Zed", "deploy-bot", "😀"]) {
    const hue = avatarHue(name);
    assert.ok(Number.isInteger(hue) && hue >= 1 && hue <= 8, `${name}: ${hue}`);
  }
});

const YES_NO = { yes: "Yes", no: "No" };

test("key-value rows keep text labels with scalar values, true and false in words, and skip the rest", () => {
  assert.deepEqual(
    keyValueRows(
      [{ label: "Branch", value: "main" }, { label: "Open", value: 3 }, { label: "Green", value: false }, { label: "Canary", value: true }, { label: "Text", value: "true" }, { label: "Empty", value: null }, { label: "Deep", value: { a: 1 } }, { value: "no label" }, "loose", null],
      YES_NO,
    ),
    [
      { label: "Branch", value: "main" },
      { label: "Open", value: "3" },
      { label: "Green", value: "No" },
      { label: "Canary", value: "Yes" },
      // A string is shown as given, even one that reads as a boolean.
      { label: "Text", value: "true" },
      { label: "Empty", value: "" },
    ],
  );
  assert.deepEqual(keyValueRows([{ label: "On", value: true }], { yes: "Oui", no: "Non" }), [{ label: "On", value: "Oui" }]);
  assert.deepEqual(keyValueRows({ label: "not a list" }, YES_NO), []);
  assert.deepEqual(keyValueRows(undefined, YES_NO), []);
});

test("a timeline writes an ISO time in the locale and leaves other text as given", () => {
  const iso = timelineTime("2026-12-09T10:00:00Z", "en-GB");
  assert.equal(iso.dateTime, "2026-12-09T10:00:00Z");
  assert.match(iso.time, /9 Dec 2026/);
  assert.deepEqual(timelineTime("yesterday"), { time: "yesterday", dateTime: null });
  assert.deepEqual(timelineTime("2026-12-09"), { time: "2026-12-09", dateTime: null });
  assert.deepEqual(timelineTime(undefined), { time: "", dateTime: null });
});

test("timeline rows need a title, and an unknown tone is neutral", () => {
  const rows = timelineRows([{ title: "Tagged", tone: "info", body: "v1" }, { title: "Odd", tone: "purple" }, { time: "no title" }, 7]);
  assert.deepEqual(
    rows.map((r) => [r.title, r.tone, r.body]),
    [
      ["Tagged", "info", "v1"],
      ["Odd", "neutral", ""],
    ],
  );
  assert.deepEqual(timelineRows("nope"), []);
});
