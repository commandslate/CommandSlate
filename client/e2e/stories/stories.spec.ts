// One test per story with a play function in the built Storybook's index: the story is opened on
// its own page, as the bare iframe shows it, and passes when Storybook says it
// rendered, which is after its play function ran. It fails on a story that
// throws while rendering, a play function that throws (a step that could not
// find its button, an `expect` that did not hold), an error the page raised
// meanwhile, or a story that never settles.
//
// A story opts out with `tags: ["!test"]`, as Storybook's own runners read it.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { expect, test } from "@playwright/test";

type Entry = { type: string; id: string; title: string; name: string; tags?: string[] };
type Outcome = { ok: boolean; kind: string; message?: string };

const index = resolve(import.meta.dirname, "../../storybook-static/index.json");
const entries: Entry[] = existsSync(index) ? Object.values((JSON.parse(readFileSync(index, "utf8")) as { entries: Record<string, Entry> }).entries) : [];
// Only stories with a play function: those click through the component and
// assert what it did. A story that only draws is looked at, not run here.
const stories = entries.filter((e) => e.type === "story" && (e.tags ?? []).includes("test") && (e.tags ?? []).includes("play-fn"));

/**
 * Stories whose play function was already failing when this run was added.
 * Each must still fail: one that passes fails the run until its line is
 * taken out, so the list only shrinks. Never add to it; fix the story.
 */
const known = new Set(JSON.parse(readFileSync(resolve(import.meta.dirname, "known-failures.json"), "utf8")) as string[]);

test("the built Storybook lists its stories", () => {
  expect(stories.length, 'no stories: run "npm run build-storybook" first').toBeGreaterThan(0);
});

/**
 * Runs in the page before Storybook loads: the moment the preview makes its
 * channel, listens for how the story ends. `storyRendered` comes after the
 * play function, so it is the pass.
 */
function listen(): void {
  const w = window as unknown as { __csOutcome: Promise<Outcome>; __STORYBOOK_ADDONS_CHANNEL__?: unknown };
  let settle: (outcome: Outcome) => void = () => undefined;
  w.__csOutcome = new Promise<Outcome>((resolve) => (settle = resolve));
  const words = (e: unknown): string => {
    const error = e as { message?: string; stack?: string; description?: string; title?: string } | undefined;
    return String(error?.message ?? error?.description ?? error?.title ?? JSON.stringify(e) ?? "").slice(0, 2000);
  };
  let channel: unknown;
  Object.defineProperty(w, "__STORYBOOK_ADDONS_CHANNEL__", {
    configurable: true,
    get: () => channel,
    set: (made: { on: (event: string, heard: (...args: unknown[]) => void) => void }) => {
      channel = made;
      made.on("storyRendered", () => settle({ ok: true, kind: "storyRendered" }));
      for (const kind of ["storyErrored", "storyThrewException", "playFunctionThrewException", "unhandledErrorsWhilePlaying", "storyMissing"])
        made.on(kind, (e) => settle({ ok: false, kind, message: words(Array.isArray(e) ? e[0] : e) }));
    },
  });
}

for (const story of stories) {
  test(`${story.title} › ${story.name}`, async ({ page }) => {
    test.fail(known.has(story.id), "in known-failures.json: fix the story, then take its line out");
    const raised: string[] = [];
    page.on("pageerror", (error) => raised.push(error.message));
    await page.addInitScript(listen);
    await page.goto(`/iframe.html?id=${encodeURIComponent(story.id)}&viewMode=story`);
    const outcome = await page.evaluate(() => (window as unknown as { __csOutcome: Promise<Outcome> }).__csOutcome);
    expect(outcome, `${story.id}: ${outcome.kind}${outcome.message ? `: ${outcome.message}` : ""}`).toMatchObject({ ok: true });
    expect(raised, `${story.id} raised on the page`).toEqual([]);
  });
}
