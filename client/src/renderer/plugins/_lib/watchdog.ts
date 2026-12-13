// Keeps every running plugin's frame alive. runtime.ts pings each loaded frame
// and the SDK answers at once; a frame that doesn't finish loading, can't be
// built, or leaves a ping unanswered is started over: a new frame, after a
// growing pause, a few times in a row. After that it is left stopped, and
// Settings > Plugins says why and offers Restart. A frame that has stayed up a
// while earns its restarts back. Any plugin benefits; none has to opt in.
import { l10n } from "../../l10n.ts";
import { pluginsState, putPlugins } from "./plugins.ts";

/** How often each loaded frame is pinged. */
export const PING_MS = 10_000;
/** How long a ping may go unanswered before the frame counts as hung. */
export const HUNG_MS = 30_000;
/** How long a frame may take from being built to having loaded. */
export const LOAD_MS = 30_000;
/** The pause before each automatic restart in a row; there are as many restarts as pauses. */
export const BACKOFF_MS: readonly number[] = [2_000, 10_000, 30_000];
/** How long a frame must stay up for its restarts in a row to be forgotten. */
export const HEALTHY_MS = 5 * 60_000;

type Health = {
  startedAt: number;
  attached: boolean;
  /** When the oldest unanswered ping went, or null when none is waiting. */
  pinged: number | null;
  /** A restart is on its way: nothing more is judged. */
  down: boolean;
};

const health = new Map<string, Health>();
/** The error the watchdog put up for each plugin, cleared when its next frame loads; it outlives the frame it was about. */
const said = new Map<string, string>();
/** Automatic restarts in a row, by plugin. */
const restarts = new Map<string, number>();
/** Plugins whose next frame is the watchdog's own restart, not the operator's or a reinstall. */
const ownRestart = new Set<string>();
const pending = new Map<string, ReturnType<typeof setTimeout>>();
let lastTick: number | null = null;

function bump(plugin: string): void {
  const generations = pluginsState().generations;
  putPlugins({ generations: { ...generations, [plugin]: (generations[plugin] ?? 0) + 1 } });
}

function setError(plugin: string, text: string | null): void {
  const { [plugin]: _was, ...errors } = pluginsState().errors;
  putPlugins({ errors: text === null ? errors : { ...errors, [plugin]: text } });
}

/** [plugin]'s frame is being built (a new one, or the first). */
export function frameStarting(plugin: string, now: number): void {
  // Turned on again, reinstalled or restarted by hand: a fresh run of restarts.
  if (!ownRestart.delete(plugin)) restarts.delete(plugin);
  health.set(plugin, { startedAt: now, attached: false, pinged: null, down: false });
}

/** [plugin]'s frame has loaded. */
export function frameAttached(plugin: string): void {
  const h = health.get(plugin);
  if (!h) return;
  h.attached = true;
  h.pinged = null;
  // What the watchdog said while it restarted goes once the new frame is up; what the plugin logged stays.
  const note = said.get(plugin);
  if (note !== undefined && pluginsState().errors[plugin] === note) setError(plugin, null);
  said.delete(plugin);
}

/** Something came from [plugin]'s frame: it is alive. */
export function frameHeard(plugin: string): void {
  const h = health.get(plugin);
  if (h) h.pinged = null;
}

/** [plugin]'s frame could not be built, for [why]. */
export function frameFailed(plugin: string, why: string): void {
  restartLater(plugin, why);
}

/** [plugin]'s frame is gone (turned off, removed, or replaced by its restart). */
export function frameStopped(plugin: string): void {
  health.delete(plugin);
}

/**
 * One look at every frame: a loaded one with no ping waiting is pinged, one
 * whose ping waited too long is restarted, and one still loading too long is
 * too. A tick long after the last (the computer slept, or timers were held
 * back) judges nothing, so time asleep never reads as a hang.
 */
export function watchdogTick(now: number, ping: (plugin: string) => boolean): void {
  const resumed = lastTick !== null && now - lastTick > PING_MS * 3;
  lastTick = now;
  for (const [plugin, h] of health) {
    if (h.down) continue;
    if (resumed) {
      h.pinged = null;
      if (!h.attached) h.startedAt = now;
      continue;
    }
    if (!h.attached) {
      if (now - h.startedAt > LOAD_MS) restartLater(plugin, l10n.plugins.installed.notLoaded);
      continue;
    }
    if (h.pinged !== null && now - h.pinged > HUNG_MS) {
      restartLater(plugin, l10n.plugins.installed.notAnswering);
      continue;
    }
    if (now - h.startedAt > HEALTHY_MS) restarts.delete(plugin);
    if (h.pinged === null && ping(plugin)) h.pinged = now;
  }
}

/** Starts [plugin] over after its pause, or, out of restarts, leaves it stopped with [why]. */
function restartLater(plugin: string, why: string): void {
  const h = health.get(plugin);
  if (h) h.down = true;
  if (pending.has(plugin)) return;
  const done = restarts.get(plugin) ?? 0;
  if (done >= BACKOFF_MS.length) {
    putPlugins({ stalled: { ...pluginsState().stalled, [plugin]: why } });
    setError(plugin, l10n.plugins.installed.stalled(why, done));
    return;
  }
  restarts.set(plugin, done + 1);
  const note = l10n.plugins.installed.restarting(why);
  said.set(plugin, note);
  setError(plugin, note);
  pending.set(
    plugin,
    setTimeout(() => {
      pending.delete(plugin);
      ownRestart.add(plugin);
      bump(plugin);
    }, BACKOFF_MS[done]),
  );
}

/** The operator's Restart: [plugin] starts over now, with its restarts in a row forgotten. */
export function restartPlugin(plugin: string): void {
  const timer = pending.get(plugin);
  if (timer) clearTimeout(timer);
  pending.delete(plugin);
  restarts.delete(plugin);
  ownRestart.delete(plugin);
  const { [plugin]: _why, ...stalled } = pluginsState().stalled;
  putPlugins({ stalled });
  setError(plugin, null);
  bump(plugin);
}

/** Forgets everything; for tests. */
export function resetWatchdog(): void {
  for (const timer of pending.values()) clearTimeout(timer);
  pending.clear();
  health.clear();
  said.clear();
  restarts.clear();
  ownRestart.clear();
  lastTick = null;
  putPlugins({ generations: {}, stalled: {}, errors: {} });
}
