// The test app's page, written with Effect: a live readout of the page's
// width, height and pixel ratio, a breakpoint badge, and a URL field that
// wraps any page in a frame under the readout (also read from `?url=`). The
// grid reflow and the animation are CSS, in index.html.
import { Data, Effect, Stream } from "effect";

import { breakpointOf, toPageUrl } from "./breakpoints.ts";

class NotAPage extends Data.TaggedError("NotAPage")<{ readonly typed: string }> {}

type Metrics = { width: number; height: number; dpr: number };

const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const readMetrics = (): Metrics => ({ width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio });

const sameMetrics = (a: Metrics, b: Metrics) => a.width === b.width && a.height === b.height && a.dpr === b.dpr;

/** Draws [m] into the readout and the badge. */
const show = (m: Metrics) =>
  Effect.sync(() => {
    const b = breakpointOf(m.width);
    byId("width").textContent = String(m.width);
    byId("height").textContent = String(m.height);
    byId("dpr").textContent = String(Math.round(m.dpr * 100) / 100);
    const badge = byId("badge");
    badge.textContent = `${b.name} · ${b.columns} col`;
    badge.dataset.breakpoint = b.name;
    document.documentElement.dataset.breakpoint = b.name;
  });

/** The page's size now, then each time it changes: a resize, or a move to a screen of another pixel ratio. */
const metrics = Stream.merge(Stream.fromEventListener(window, "resize"), Stream.fromEventListener(window.visualViewport ?? window, "resize")).pipe(
  Stream.map(readMetrics),
  Stream.merge(Stream.succeed(readMetrics())),
  Stream.changesWith(sameMetrics),
);

/** Wraps [url] in the page's frame (or shows the demo again for none), and keeps it in `?url=` so a reload or a copied link opens on it. */
const wrap = (url: string | null) =>
  Effect.sync(() => {
    const frame = byId<HTMLIFrameElement>("wrapped");
    const address = new URL(window.location.href);
    if (url) {
      frame.src = url;
      address.searchParams.set("url", url);
    } else {
      frame.removeAttribute("src");
      address.searchParams.delete("url");
    }
    document.body.dataset.wrapping = url ? "true" : "false";
    byId<HTMLInputElement>("url").value = url ?? "";
    byId("url-error").textContent = "";
    window.history.replaceState(null, "", address);
  });

const parseTyped = (typed: string) =>
  typed.trim() === "" ? Effect.succeed(null) : Effect.fromNullishOr(toPageUrl(typed)).pipe(Effect.mapError(() => new NotAPage({ typed })));

// The stream below hears a submit only after the browser has acted on it, so the page's own
// navigation is held off here, as the event happens.
byId("url-form").addEventListener("submit", (event) => event.preventDefault());

/** Each URL the field is sent with. */
const submitted = Stream.fromEventListener<SubmitEvent>(byId("url-form"), "submit").pipe(Stream.map(() => byId<HTMLInputElement>("url").value));

const onSubmit = (typed: string) =>
  parseTyped(typed).pipe(
    Effect.flatMap(wrap),
    Effect.catchTag("NotAPage", (e) =>
      Effect.sync(() => {
        byId("url-error").textContent = `"${e.typed}" is not an http(s) address.`;
      }),
    ),
  );

const main = Effect.gen(function* () {
  const start = new URL(window.location.href).searchParams.get("url");
  yield* wrap(start ? toPageUrl(start) : null);
  yield* Effect.forkChild(Stream.runForEach(metrics, show));
  yield* Stream.runForEach(submitted, onSubmit);
});

Effect.runFork(main);
