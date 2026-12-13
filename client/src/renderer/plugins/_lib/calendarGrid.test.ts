import assert from "node:assert/strict";
import { test } from "node:test";

import { addMonths, dateOf, dayOf, eventsOn, isMultiDay, isoDay, monthGrid, parseWhen, placeEvents, startOfWeek, stepDay, today, weekBars, weekdayOf, weekOf } from "./calendarGrid.ts";

const MONDAY = 1;
const SUNDAY = 0;

test("day numbers round-trip and know their weekday", () => {
  assert.equal(dayOf(1970, 1, 1), 0);
  assert.equal(weekdayOf(0), 4);
  const day = dayOf(2026, 12, 9);
  assert.deepEqual(dateOf(day), { year: 2026, month: 12, date: 9 });
  assert.equal(isoDay(day), "2026-12-09");
  assert.equal(weekdayOf(day), 3);
  assert.equal(weekdayOf(dayOf(1969, 12, 31)), 3);
});

test("a month's grid is whole weeks from the 1st's week to the last day's", () => {
  // December 2026 starts on a Tuesday and ends on a Thursday.
  const grid = monthGrid(2026, 12, MONDAY);
  assert.equal(grid.length, 5);
  assert.ok(grid.every((week) => week.length === 7));
  assert.equal(isoDay(grid[0][0]), "2026-11-30");
  assert.equal(isoDay(grid[4][6]), "2027-01-03");
  assert.ok(grid.every((week) => weekdayOf(week[0]) === MONDAY));
  // Starting on Sunday shifts every row.
  const sunday = monthGrid(2026, 12, SUNDAY);
  assert.equal(isoDay(sunday[0][0]), "2026-11-29");
  assert.ok(sunday.every((week) => weekdayOf(week[0]) === SUNDAY));
});

test("a month takes four to six weeks", () => {
  // February 2027 begins on a Monday and has 28 days: exactly four Monday weeks.
  assert.equal(monthGrid(2027, 2, MONDAY).length, 4);
  // August 2026 begins on a Saturday and has 31 days: six Monday weeks.
  assert.equal(monthGrid(2026, 8, MONDAY).length, 6);
  // Every month of a leap year covers each of its days once.
  for (let m = 1; m <= 12; m++) {
    const days = monthGrid(2028, m, MONDAY)
      .flat()
      .filter((d) => dateOf(d).month === m);
    assert.equal(days.length, dayOf(2028, m + 1, 1) - dayOf(2028, m, 1), `month ${m}`);
  }
});

test("a week is seven days from its first", () => {
  const wed = dayOf(2026, 12, 9);
  assert.deepEqual(weekOf(wed, MONDAY).map(isoDay), ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
  assert.equal(isoDay(startOfWeek(wed, SUNDAY)), "2026-12-06");
  // A Sunday is the last day of a Monday week and the first of a Sunday week.
  const sun = dayOf(2026, 12, 13);
  assert.equal(isoDay(startOfWeek(sun, MONDAY)), "2026-12-07");
  assert.equal(startOfWeek(sun, SUNDAY), sun);
});

test("months step with the date held to the month's length", () => {
  assert.equal(isoDay(addMonths(dayOf(2027, 1, 31), 1)), "2027-02-28");
  assert.equal(isoDay(addMonths(dayOf(2028, 1, 31), 1)), "2028-02-29");
  assert.equal(isoDay(addMonths(dayOf(2026, 12, 9), 1)), "2027-01-09");
  assert.equal(isoDay(addMonths(dayOf(2026, 1, 15), -1)), "2025-12-15");
  assert.equal(isoDay(addMonths(dayOf(2026, 3, 31), -13)), "2025-02-28");
});

test("dates and times read as written; bad ones are nothing", () => {
  assert.deepEqual(parseWhen("2026-12-09"), { day: dayOf(2026, 12, 9), minutes: null });
  assert.deepEqual(parseWhen("2026-12-09T14:30"), { day: dayOf(2026, 12, 9), minutes: 870 });
  assert.deepEqual(parseWhen("2026-12-09 08:05:59"), { day: dayOf(2026, 12, 9), minutes: 485 });
  for (const bad of ["2026-02-30", "2026-13-01", "2026-12-9", "tomorrow", "2026-12-09T25:00", 20261209, null]) {
    assert.equal(parseWhen(bad), null, String(bad));
  }
  // A zoned time lands on the reader's own clock.
  const zoned = parseWhen("2026-12-09T12:00:00Z")!;
  const local = new Date("2026-12-09T12:00:00Z");
  assert.equal(zoned.day, today(local));
  assert.equal(zoned.minutes, local.getHours() * 60 + local.getMinutes());
});

test("events cover their days, all-day first, then by time, then as listed", () => {
  const placed = placeEvents([
    { title: "Standup", start: "2026-12-09T09:30" },
    { title: "Release week", start: "2026-12-07", end: "2026-12-11" },
    { title: "Lunch", start: "2026-12-09T12:00" },
    { title: "Early", start: "2026-12-09T08:00" },
    { title: "No start" },
    { title: "Backwards", start: "2026-12-09", end: "2026-12-01" },
    "junk",
  ]);
  assert.deepEqual(
    eventsOn(placed, dayOf(2026, 12, 9)).map((p) => p.index),
    [1, 5, 3, 0, 2],
  );
  assert.deepEqual(
    eventsOn(placed, dayOf(2026, 12, 11)).map((p) => p.index),
    [1],
  );
  assert.deepEqual(eventsOn(placed, dayOf(2026, 12, 12)), []);
});

test("an event over many days is cut to the most a calendar draws", () => {
  const [p] = placeEvents([{ start: "2026-01-01", end: "2027-01-01" }]);
  assert.equal(p.last - p.first + 1, 62);
});

test("multi-day events are bars on the first lane free across their days", () => {
  // The week of Monday 7 December 2026.
  const week = weekOf(dayOf(2026, 12, 9), MONDAY);
  const placed = placeEvents([
    { title: "Release week", start: "2026-12-07", end: "2026-12-11" },
    { title: "Standup", start: "2026-12-09T09:30" },
    { title: "Offsite", start: "2026-12-10", end: "2026-12-15" },
    { title: "Freeze", start: "2026-12-01", end: "2026-12-08" },
    { title: "Weekend", start: "2026-12-12", end: "2026-12-13" },
    { title: "Next week", start: "2026-12-14", end: "2026-12-16" },
  ]);
  assert.deepEqual(weekBars(placed, week), [
    // Release week and Freeze (begun last week) both start at column 0; the longer goes first.
    { index: 0, from: 0, to: 4, lane: 0, before: false, after: false },
    { index: 3, from: 0, to: 1, lane: 1, before: true, after: false },
    // Offsite overlaps Release week but not Freeze, so it takes lane 1.
    { index: 2, from: 3, to: 6, lane: 1, before: false, after: true },
    // Weekend is free of Release week by Saturday, so it goes back to lane 0.
    { index: 4, from: 5, to: 6, lane: 0, before: false, after: false },
  ]);
  // A one-day event is never a bar.
  assert.ok(!weekBars(placed, week).some((b) => b.index === 1));
  assert.equal(isMultiDay(placed[1]), false);
  assert.deepEqual(weekBars([], week), []);
});

test("the keyboard steps days, weeks, week ends and months", () => {
  const wed = dayOf(2026, 12, 9);
  assert.equal(isoDay(stepDay(wed, "ArrowRight", MONDAY)!), "2026-12-10");
  assert.equal(isoDay(stepDay(wed, "ArrowLeft", MONDAY)!), "2026-12-08");
  assert.equal(isoDay(stepDay(wed, "ArrowUp", MONDAY)!), "2026-12-02");
  assert.equal(isoDay(stepDay(wed, "ArrowDown", MONDAY)!), "2026-12-16");
  assert.equal(isoDay(stepDay(wed, "Home", MONDAY)!), "2026-12-07");
  assert.equal(isoDay(stepDay(wed, "End", MONDAY)!), "2026-12-13");
  assert.equal(isoDay(stepDay(wed, "PageUp", MONDAY)!), "2026-11-09");
  assert.equal(isoDay(stepDay(wed, "PageDown", MONDAY)!), "2027-01-09");
  assert.equal(stepDay(wed, "Enter", MONDAY), null);
});
