import assert from "node:assert/strict";
import { test } from "node:test";

import { clampIso, dateBounds, dateMode, edgeBounds, pickRange, readIso, readRange, reversed, writeIso } from "./dates.ts";

test("enableDate and enableTime pick the mode, a date alone by default", () => {
  assert.equal(dateMode(undefined, undefined), "date");
  assert.equal(dateMode(true, undefined), "date");
  assert.equal(dateMode(undefined, true), "time");
  assert.equal(dateMode(false, true), "time");
  assert.equal(dateMode(true, true), "datetime");
  // Neither on: still a date, never a field that picks nothing.
  assert.equal(dateMode(false, false), "date");
});

test("a date reads as YYYY-MM-DD, and only a real calendar day does", () => {
  assert.equal(readIso("2026-12-09", "date"), "2026-12-09");
  assert.equal(readIso(" 2026-12-09 ", "date"), "2026-12-09");
  assert.equal(readIso("2028-02-29", "date"), "2028-02-29");
  for (const bad of ["2026-02-29", "2026-02-30", "2026-13-01", "2026-00-10", "2026-04-31", "2026-12-9", "09/12/2026", "2026-12-09junk", "", "today"]) {
    assert.equal(readIso(bad, "date"), "", bad);
  }
  for (const bad of [undefined, null, 20261209, {}, ["2026-12-09"]]) assert.equal(readIso(bad, "date"), "", String(bad));
});

test("a time reads as HH:MM, seconds and a zone dropped without shifting", () => {
  assert.equal(readIso("14:30", "time"), "14:30");
  assert.equal(readIso("14:30:59", "time"), "14:30");
  assert.equal(readIso("14:30:59.123Z", "time"), "14:30");
  assert.equal(readIso("00:00", "time"), "00:00");
  assert.equal(readIso("23:59+05:30", "time"), "23:59");
  for (const bad of ["24:00", "12:60", "9:30", "1430", "14:30pm"]) assert.equal(readIso(bad, "time"), "", bad);
});

test("a date and time is read whole, each part from where it is", () => {
  assert.equal(readIso("2026-12-09T14:30", "datetime"), "2026-12-09T14:30");
  assert.equal(readIso("2026-12-09T14:30:00Z", "datetime"), "2026-12-09T14:30");
  assert.equal(readIso("2026-12-09T14:30:00+01:00", "datetime"), "2026-12-09T14:30");
  // A date alone is midnight; a time alone has no day to stand on.
  assert.equal(readIso("2026-12-09", "datetime"), "2026-12-09T00:00");
  assert.equal(readIso("14:30", "datetime"), "");
  // A date field keeps the day, a time field the time.
  assert.equal(readIso("2026-12-09T14:30:00Z", "date"), "2026-12-09");
  assert.equal(readIso("2026-12-09T14:30:00Z", "time"), "14:30");
  for (const bad of ["2026-02-30T10:00", "2026-12-09T25:00", "2026-12-09T", "T14:30"]) assert.equal(readIso(bad, "datetime"), "", bad);
});

test("what is written is ISO 8601, a date and time with its seconds as A2UI writes it", () => {
  assert.equal(writeIso("2026-12-09", "date"), "2026-12-09");
  assert.equal(writeIso("14:30", "time"), "14:30");
  assert.equal(writeIso("2026-12-09T14:30", "datetime"), "2026-12-09T14:30:00");
  assert.equal(writeIso("", "datetime"), "");
  assert.equal(writeIso("2026-02-30", "date"), "");
});

test("min and max read in the field's form, swapped when given the wrong way round", () => {
  assert.deepEqual(dateBounds("2026-01-01", "2026-12-31", "date"), { min: "2026-01-01", max: "2026-12-31" });
  assert.deepEqual(dateBounds("2026-12-31", "2026-01-01", "date"), { min: "2026-01-01", max: "2026-12-31" });
  assert.deepEqual(dateBounds("09:00", undefined, "time"), { min: "09:00", max: "" });
  assert.deepEqual(dateBounds(undefined, "not a date", "date"), { min: "", max: "" });
  assert.deepEqual(dateBounds("2026-12-01", "2026-12-02T18:00:00Z", "datetime"), { min: "2026-12-01T00:00", max: "2026-12-02T18:00" });
});

test("a pick outside min or max is held to the nearer one; nothing picked stays empty", () => {
  const bounds = { min: "2026-01-01", max: "2026-12-31" };
  assert.equal(clampIso("2025-06-01", bounds), "2026-01-01");
  assert.equal(clampIso("2027-06-01", bounds), "2026-12-31");
  assert.equal(clampIso("2026-06-01", bounds), "2026-06-01");
  assert.equal(clampIso("2026-01-01", bounds), "2026-01-01");
  assert.equal(clampIso("", bounds), "");
  assert.equal(clampIso("08:15", { min: "09:00", max: "" }), "09:00");
  assert.equal(clampIso("2026-12-09T23:00", { min: "", max: "2026-12-09T18:00" }), "2026-12-09T18:00");
  assert.equal(clampIso("2026-06-01", { min: "", max: "" }), "2026-06-01");
});

test("a range reads as two dates as given, a missing or bad end left empty", () => {
  assert.deepEqual(readRange({ start: "2026-12-01", end: "2026-12-09" }), { start: "2026-12-01", end: "2026-12-09" });
  // Reversed stays reversed, so the DateRange can say so rather than swap the operator's ends.
  assert.deepEqual(readRange({ start: "2026-12-09", end: "2026-12-01" }), { start: "2026-12-09", end: "2026-12-01" });
  assert.deepEqual(readRange({ start: "2026-12-01T10:00:00Z" }), { start: "2026-12-01", end: "" });
  assert.deepEqual(readRange({ start: "soon", end: "2026-12-09" }), { start: "", end: "2026-12-09" });
  for (const bad of [undefined, null, "2026-12-01/2026-12-09", ["2026-12-01", "2026-12-09"], 5]) {
    assert.deepEqual(readRange(bad), { start: "", end: "" }, String(bad));
  }
});

test("picking one end sets only that end, inside min and max", () => {
  const bounds = { min: "2026-01-01", max: "2026-12-31" };
  const range = { start: "2026-03-01", end: "2026-03-10" };
  assert.deepEqual(pickRange(range, "start", "2026-03-05", bounds), { start: "2026-03-05", end: "2026-03-10" });
  assert.deepEqual(pickRange(range, "end", "2026-04-01", bounds), { start: "2026-03-01", end: "2026-04-01" });
  // A start past the end, or an end before the start, is kept as picked: the other end never moves.
  assert.deepEqual(pickRange(range, "start", "2026-03-20", bounds), { start: "2026-03-20", end: "2026-03-10" });
  assert.deepEqual(pickRange(range, "end", "2026-02-01", bounds), { start: "2026-03-01", end: "2026-02-01" });
  assert.equal(reversed(pickRange(range, "end", "2026-02-01", bounds)), true);
  // Outside the bounds, held to them.
  assert.deepEqual(pickRange(range, "start", "2025-12-25", bounds), { start: "2026-01-01", end: "2026-03-10" });
  assert.deepEqual(pickRange(range, "end", "2027-01-05", bounds), { start: "2026-03-01", end: "2026-12-31" });
  assert.deepEqual(pickRange({ start: "", end: "2026-06-01" }, "start", "2027-01-01", bounds), { start: "2026-12-31", end: "2026-06-01" });
  // Clearing one end leaves the other.
  assert.deepEqual(pickRange(range, "end", "", bounds), { start: "2026-03-01", end: "" });
  assert.deepEqual(pickRange({ start: "", end: "" }, "end", "2026-05-05", bounds), { start: "", end: "2026-05-05" });
  // A bad pick is no pick.
  assert.deepEqual(pickRange(range, "start", "2026-02-30", bounds), { start: "", end: "2026-03-10" });
});

test("a range is reversed only when both ends are set and the end comes first", () => {
  assert.equal(reversed({ start: "2026-03-10", end: "2026-03-01" }), true);
  assert.equal(reversed({ start: "2026-03-01", end: "2026-03-01" }), false);
  assert.equal(reversed({ start: "2026-03-01", end: "2026-03-10" }), false);
  assert.equal(reversed({ start: "2026-03-10", end: "" }), false);
  assert.equal(reversed({ start: "", end: "2026-03-01" }), false);
});

test("each end's picker stops at the other end, inside min and max", () => {
  const bounds = { min: "2026-01-01", max: "2026-12-31" };
  assert.deepEqual(edgeBounds({ start: "2026-03-01", end: "2026-03-10" }, bounds), {
    start: { min: "2026-01-01", max: "2026-03-10" },
    end: { min: "2026-03-01", max: "2026-12-31" },
  });
  // An end not yet picked leaves the other its min or max.
  assert.deepEqual(edgeBounds({ start: "", end: "" }, bounds), { start: bounds, end: bounds });
  assert.deepEqual(edgeBounds({ start: "", end: "2026-05-01" }, { min: "", max: "" }), { start: { min: "", max: "2026-05-01" }, end: { min: "", max: "" } });
  // Reversed: neither picker hides the day that would put it right.
  assert.deepEqual(edgeBounds({ start: "2026-03-10", end: "2026-03-01" }, bounds), { start: bounds, end: bounds });
});
