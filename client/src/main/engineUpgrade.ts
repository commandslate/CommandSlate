// Keeps the engine on this app's build, so installing an update needs no
// thought about it. The engine outlives the app (it holds the terminals and
// agents), so a restart into a new app finds the old engine still running.
// On connecting, an engine of another version is replaced:
//
// - one that can (upg1, macOS and Linux) execs the new build in its own
//   place once nothing is mid-way, and every terminal and agent keeps
//   running (`rust/engine/src/server/upgrade.rs`). Meanwhile it holds new
//   turns in their queues, so the wait is the turns already running; it is
//   asked again every few seconds for what it waits on, which the bottom
//   bar and the tray show ([Keeper.update]);
// - an older one, or one on Windows, is stopped once nothing runs in it,
//   and started again from this build.
//
// On Linux an AppImage's files live in a mount that goes when the app
// quits, so the engine runs from a copy in the data root instead.
//
// An update that did not change the engine (the same build id from CI, see
// tool/engine_build_id.sh) replaces nothing: the running engine is relabeled
// to this version at once, with no exec and no wait for running turns. The
// id compared is the one this app's own bundled binary prints, never the
// feed's, and an engine or bundle without one is upgraded as above.
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import type { EngineUpdate } from "../shared/bridge.ts";

/** What a connected engine says of itself. */
interface EngineFacts {
  readonly daemonVersion: string;
  readonly capabilities: readonly string[];
  readonly pid: number;
  /** The id CI built it from; absent for a local or dirty build, or an engine from before ids. */
  readonly buildId?: string;
}

type EngineAction =
  /** Already this build. */
  | "current"
  /** This very build under another version: relabel it, nothing restarted. */
  | "relabel"
  /** Exec this build in place. */
  | "upgrade"
  /** Stop it once idle, and start this build. */
  | "restartWhenIdle"
  /** Not this app's to replace (a dev run's). */
  | "leave";

/**
 * What to do with [engine]. [bundledBuildId] is this app's own engine's id,
 * as it prints it: only when both it and the engine's are there and equal is
 * the engine relabeled rather than replaced.
 */
export function engineAction(
  engine: EngineFacts,
  appVersion: string,
  replaces: boolean,
  platform: string = process.platform,
  bundledBuildId: string | null = null,
): EngineAction {
  if (!replaces) return "leave";
  if (engine.daemonVersion === appVersion) return "current";
  if (engine.buildId && bundledBuildId && engine.buildId === bundledBuildId) return "relabel";
  return platform !== "win32" && engine.capabilities.includes("upg1") ? "upgrade" : "restartWhenIdle";
}

/**
 * What the update dialog says of the engine, before anything downloads:
 * "kept" when the feed's engineBuildId is the running engine's (the update
 * will relabel it), "upgraded" when they differ, null when either is
 * missing. Only said: what happens is decided after the install, against
 * the bundled binary itself ([engineAction]).
 */
export function updateEngineLine(feedBuildId: unknown, runningBuildId: string | null | undefined): "kept" | "upgraded" | null {
  if (typeof feedBuildId !== "string" || !BUILD_ID.test(feedBuildId) || !runningBuildId) return null;
  return feedBuildId === runningBuildId ? "kept" : "upgraded";
}

/** An engine build id as `cs-engine --build-id` prints one. */
const BUILD_ID = /^[0-9a-f]{8,64}$/;
const BUILD_ID_BUDGET_MS = 5_000;

const asBuildId = (out: string): string | null => {
  const id = out.trim();
  return BUILD_ID.test(id) ? id : null;
};

/** The build id [executable] prints (`cs-engine --build-id`); null for none, or when it cannot say. */
export function buildIdOf(executable: string): Promise<string | null> {
  return new Promise((done) => {
    execFile(executable, ["--build-id"], { timeout: BUILD_ID_BUDGET_MS, windowsHide: true }, (error, stdout) => done(error ? null : asBuildId(String(stdout))));
  });
}

/** [buildIdOf], waited for: for the AppImage copy's folder, chosen before anything starts. */
export function buildIdOfSync(executable: string): string | null {
  try {
    return asBuildId(execFileSync(executable, ["--build-id"], { timeout: BUILD_ID_BUDGET_MS, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).toString());
  } catch {
    return null;
  }
}

/** A folder name for [name]. */
const safe = (name: string) => name.replace(/[^A-Za-z0-9._-]/g, "_");

/**
 * The folder an AppImage's engine copy is kept in: by build id, so an update
 * that relabels the running engine keeps running the same file and the
 * prune never removes it; by version for a build with no id.
 */
export const engineFolder = (version: string, buildId: string | null) => (buildId ? `build-${safe(buildId)}` : safe(version));

/** Our own agents' programs, which the engine looks for beside itself. */
const SHIPPED_AGENTS = ["slate", "slate-agent"];

/** Where the engine of [folder] ([engineFolder]) is kept in [dataDir]. */
export const engineHome = (dataDir: string, folder: string) => join(dataDir, "engine", folder);

/**
 * The engine to run: [bundled] itself, or in an AppImage a copy in the data
 * root with the agents shipped beside it ([SHIPPED_AGENTS]), which outlives the AppImage's mount (the agents' tool server and its
 * hooks are this same file). [bundled] when the copy cannot be made.
 * [folder] is [engineFolder]'s.
 */
export function stableEngine(bundled: string, dataDir: string, folder: string, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string {
  if (platform !== "linux" || !env.APPIMAGE) return bundled;
  const home = engineHome(dataDir, folder);
  try {
    mkdirSync(home, { recursive: true });
    const agents = SHIPPED_AGENTS.map((name) => join(dirname(bundled), name)).filter((path) => existsSync(path));
    for (const from of [...agents, bundled]) {
      const to = join(home, basename(from));
      if (existsSync(to) && statSync(to).size === statSync(from).size) continue;
      // Copied whole under another name first: a half-written program is never run.
      const part = `${to}.part`;
      copyFileSync(from, part);
      chmodSync(part, 0o755);
      renameSync(part, to);
    }
    return join(home, basename(bundled));
  } catch (e) {
    console.warn(`[engine] could not copy the engine out of the AppImage: ${(e as Error).message}`);
    return bundled;
  }
}

/**
 * Removes every kept engine but [folder]'s ([engineFolder]), called once the
 * running engine is this build's: by then it runs from [folder]'s copy, a
 * relabeled one included, since the same id keeps the same folder.
 */
export function pruneEngines(dataDir: string, folder: string): void {
  const root = join(dataDir, "engine");
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return;
  }
  for (const name of names.filter((n) => n !== folder)) {
    try {
      rmSync(join(root, name), { recursive: true, force: true });
    } catch {
      // Tried again at the next start.
    }
  }
}

/** A reply as the keeper reads one: its type, or the refusal's code. */
export type Asked = { type: string; [field: string]: unknown } | { refused: string; code?: string };

interface KeeperOptions {
  readonly appVersion: string;
  /** The build to replace the engine with. */
  readonly executable: string;
  readonly dataDir: string;
  /** This build's [engineFolder], which the prune keeps; the version's when not given. */
  readonly engineFolder?: string;
  /**
   * This app's bundled engine's build id, as the binary itself prints it
   * ([buildIdOf], asked once per app run); null for none. Not given: never relabels.
   */
  readonly bundledBuildId?: () => Promise<string | null>;
  /** The engine was relabeled to [version]: it reports that from now on. */
  readonly relabeled?: (version: string) => void;
  /** Whether this app replaces engines at all: a packaged one does. */
  readonly replaces: boolean;
  readonly ask: (body: { type: string; [field: string]: unknown }) => Promise<Asked>;
  /**
   * Asked once per engine that cannot update in place while [running]
   * sessions run in it: true restarts it now, stopping them.
   */
  readonly confirmRestart?: (running: number) => Promise<boolean>;
  readonly log: (line: string) => void;
  readonly platform?: string;
  /** How often an engine waiting to be restarted is looked at. */
  readonly idlePollMs?: number;
  /** How often an engine waiting to upgrade in place is asked what it waits on. */
  readonly upgradePollMs?: number;
  /** What [Keeper.update] says has changed. */
  readonly changed?: () => void;
}

interface Keeper {
  /** Each connect, with the engine; null when it is lost. */
  readonly connected: (engine: EngineFacts | null) => void;
  /**
   * The engine was asked to upgrade and has gone since, not long ago: it is
   * replacing itself and comes back on its own, so none is started meanwhile.
   */
  readonly upgrading: () => boolean;
  /** The connected engine's version where it is behind this build and this app replaces it; null otherwise. */
  readonly behind: () => string | null;
  /** The update under way for the connected engine; null when it is on this build, or the app leaves it be. */
  readonly update: () => EngineUpdate | null;
  /** The tray's Update engine: in place where the engine can, else a restart now (asked first while anything runs). */
  readonly updateNow: () => Promise<void>;
}

/** How long an upgrading engine is waited for before it counts as lost. */
export const UPGRADE_GRACE_MS = 30_000;

/** How often a waiting upgrade is asked what it waits on. */
const UPGRADE_POLL_MS = 3_000;

export function keepEngineCurrent(o: KeeperOptions, now: () => number = Date.now): Keeper {
  let timer: ReturnType<typeof setInterval> | null = null;
  let asked: number | null = null;
  let lostAt: number | null = null;
  /** The engines (by pid and version) that said no: they wait to be idle. */
  const refused = new Set<string>();
  const stopPolling = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  /** The engines (by pid and version) the operator was asked about. */
  const offered = new Set<string>();

  /** What the asked engine said it waits on, last time. */
  let waitingOn: string | null = null;
  let upgradeTimer: ReturnType<typeof setInterval> | null = null;
  const stopAskingAgain = () => {
    if (upgradeTimer) clearInterval(upgradeTimer);
    upgradeTimer = null;
  };
  const sayWaiting = (why: string | null) => {
    if (why === waitingOn) return;
    waitingOn = why;
    if (why) o.log(`engine upgrade to ${o.appVersion} waits: ${why}`);
    o.changed?.();
  };

  const restartWhenIdle = (engine: EngineFacts) => {
    o.log(`engine ${engine.daemonVersion} will be restarted as ${o.appVersion} once nothing runs in it`);
    const id = `${engine.pid}:${engine.daemonVersion}`;
    let busy = false;
    const look = async () => {
      if (busy) return;
      busy = true;
      try {
        const listed = await o.ask({ type: "list" });
        const sessions = "type" in listed && Array.isArray(listed.sessions) ? (listed.sessions as { running?: boolean }[]) : null;
        if (!sessions) return;
        const running = sessions.filter((s) => s.running).length;
        if (running > 0) {
          // Once per engine: a "Not now" waits for idle without asking again.
          if (!o.confirmRestart || offered.has(id)) return;
          offered.add(id);
          if (!(await o.confirmRestart(running))) return o.log(`engine ${engine.daemonVersion}: restart put off until nothing runs`);
          o.log(`engine ${engine.daemonVersion}: restarting it as ${o.appVersion} now, as asked, stopping ${running} session(s)`);
        } else {
          o.log(`engine ${engine.daemonVersion} is idle: restarting it as ${o.appVersion}`);
        }
        stopPolling();
        await o.ask({ type: "shutdown" });
      } finally {
        busy = false;
      }
    };
    timer = setInterval(() => void look(), o.idlePollMs ?? 30_000);
    void look();
  };

  /** Asks [engine] to exec this build in its own place; one that cannot is restarted once idle instead. */
  const askUpgrade = async (engine: EngineFacts) => {
    const id = `${engine.pid}:${engine.daemonVersion}`;
    const again = asked === engine.pid;
    const reply = await o.ask({ type: "upgrade", executable: o.executable, version: o.appVersion });
    // Gone, or another engine, while it was asked.
    if (current?.pid !== engine.pid) return;
    if ("type" in reply && reply.type === "ok") {
      asked = engine.pid;
      if (!again) o.log(`engine ${engine.daemonVersion} will upgrade to ${o.appVersion} once nothing is mid-way`);
      sayWaiting(typeof reply.waitingOn === "string" ? reply.waitingOn : null);
      // Asked again while it waits: the engine says what it waits on only when asked.
      if (!upgradeTimer) {
        upgradeTimer = setInterval(() => {
          if (current && asked === current.pid) void askUpgrade(current);
        }, o.upgradePollMs ?? UPGRADE_POLL_MS);
        upgradeTimer.unref?.();
      }
    } else if ("refused" in reply && reply.code === "upgradeUnsupported") {
      refused.add(id);
      stopAskingAgain();
      sayWaiting(null);
      o.log(`engine ${engine.daemonVersion} cannot upgrade in place (${reply.refused})`);
      restartWhenIdle(engine);
      o.changed?.();
    } else if (again) {
      // A look while it waits that went unanswered: the next one asks again.
    } else {
      // The connection went, or the build is not there: the next connect asks again.
      o.log(`engine ${engine.daemonVersion} was not upgraded: ${"refused" in reply ? reply.refused : reply.type}`);
    }
  };

  /** The engine connected now, if any. */
  let current: EngineFacts | null = null;
  /** The engine (by pid) whose build id is being compared with this build's: no update is shown for it meanwhile. */
  let comparing: number | null = null;
  const behind = (engine: EngineFacts | null): engine is EngineFacts => {
    if (!engine || engine.pid === comparing) return false;
    const action = engineAction(engine, o.appVersion, o.replaces, o.platform);
    return action === "upgrade" || action === "restartWhenIdle";
  };
  const folder = o.engineFolder ?? safe(o.appVersion);

  /** Upgrades [engine] in place, or restarts it once idle where it cannot. */
  const replace = (engine: EngineFacts) => {
    const id = `${engine.pid}:${engine.daemonVersion}`;
    if (engineAction(engine, o.appVersion, o.replaces, o.platform) === "restartWhenIdle" || refused.has(id)) return restartWhenIdle(engine);
    // Asked again on a reconnect: the engine keeps one upgrade, the last asked.
    void askUpgrade(engine);
  };

  /**
   * Relabels [engine] when this app's bundled binary says it is the same
   * build: "replace" when it is not, cannot say, or the engine refuses;
   * "gone" when another engine (or none) is connected by the time it is known.
   */
  const relabel = async (engine: EngineFacts, bundledBuildId: () => Promise<string | null>): Promise<"relabeled" | "replace" | "gone"> => {
    const bundled = await bundledBuildId().catch(() => null);
    if (current !== engine) return "gone";
    if (engineAction(engine, o.appVersion, o.replaces, o.platform, bundled) !== "relabel") {
      o.log(`engine ${engine.daemonVersion} is build ${engine.buildId}, this app's is ${bundled ?? "unknown"}: replacing it`);
      return "replace";
    }
    const reply = await o.ask({ type: "relabel", version: o.appVersion, buildId: bundled });
    if (current !== engine) return "gone";
    if (!("type" in reply) || reply.type !== "ok") {
      o.log(`engine ${engine.daemonVersion} was not relabeled (${"refused" in reply ? reply.refused : reply.type}): replacing it`);
      return "replace";
    }
    o.log(`engine ${engine.daemonVersion} is this build (${bundled}): relabeled ${o.appVersion}, nothing restarted`);
    current = { ...engine, daemonVersion: o.appVersion };
    asked = null;
    pruneEngines(o.dataDir, folder);
    o.relabeled?.(o.appVersion);
    return "relabeled";
  };

  return {
    upgrading: () => asked !== null && (lostAt === null || now() - lostAt < UPGRADE_GRACE_MS),
    behind: () => (behind(current) ? current.daemonVersion : null),
    update: () => {
      const engine = current;
      if (!behind(engine)) return null;
      const inPlace = engineAction(engine, o.appVersion, o.replaces, o.platform) === "upgrade" && !refused.has(`${engine.pid}:${engine.daemonVersion}`);
      return { from: engine.daemonVersion, to: o.appVersion, inPlace, waitingOn: inPlace && asked === engine.pid ? waitingOn : null };
    },
    updateNow: async () => {
      const engine = current;
      if (!behind(engine)) return;
      const id = `${engine.pid}:${engine.daemonVersion}`;
      const action = engineAction(engine, o.appVersion, o.replaces, o.platform);
      if (action === "upgrade" && !refused.has(id)) return askUpgrade(engine);
      // It cannot upgrade in place: restarted now, asking first while anything runs in it.
      stopPolling();
      const listed = await o.ask({ type: "list" });
      const sessions = "type" in listed && Array.isArray(listed.sessions) ? (listed.sessions as { running?: boolean }[]) : [];
      const running = sessions.filter((s) => s.running).length;
      if (running > 0 && o.confirmRestart && !(await o.confirmRestart(running))) {
        offered.add(id);
        return restartWhenIdle(engine);
      }
      o.log(`engine ${engine.daemonVersion}: restarting it as ${o.appVersion} now, as asked`);
      await o.ask({ type: "shutdown" });
    },
    connected: (engine) => {
      stopPolling();
      stopAskingAgain();
      current = engine;
      comparing = null;
      if (!engine) {
        lostAt ??= now();
        return;
      }
      lostAt = null;
      // Another process: whatever it was asked was asked of the one before.
      if (asked !== null && asked !== engine.pid) asked = null;
      // A new engine, or this one after the exec: what it waited on is the past.
      sayWaiting(null);
      const action = engineAction(engine, o.appVersion, o.replaces, o.platform);
      if (action === "current") {
        asked = null;
        pruneEngines(o.dataDir, folder);
        return;
      }
      if (action === "leave") return;
      // An engine with a build id may be this very build: asked first, replaced only if not.
      const bundledBuildId = o.bundledBuildId;
      if (engine.buildId && bundledBuildId) {
        comparing = engine.pid;
        void relabel(engine, bundledBuildId)
          .catch(() => "replace" as const)
          .then((how) => {
            if (how === "gone" || current?.pid !== engine.pid) return;
            comparing = null;
            if (how === "replace") replace(engine);
            o.changed?.();
          });
        return;
      }
      replace(engine);
    },
  };
}
