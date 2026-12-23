import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  type Asked,
  engineAction,
  engineFolder,
  engineHome,
  keepEngineCurrent,
  pruneEngines,
  stableEngine,
  UPGRADE_GRACE_MS,
  updateEngineLine,
} from "./engineUpgrade.ts";

const engine = (daemonVersion: string, capabilities: string[] = ["upg1"], pid = 10) => ({ daemonVersion, capabilities, pid });

test("an engine of another build is upgraded in place where it can be, else restarted once idle", () => {
  assert.equal(engineAction(engine("0.1.7"), "0.1.7", true, "linux"), "current");
  assert.equal(engineAction(engine("0.1.6"), "0.1.7", true, "linux"), "upgrade");
  assert.equal(engineAction(engine("0.1.6"), "0.1.7", true, "darwin"), "upgrade");
  assert.equal(engineAction(engine("0.1.5", []), "0.1.7", true, "linux"), "restartWhenIdle");
  assert.equal(engineAction(engine("0.1.6"), "0.1.7", true, "win32"), "restartWhenIdle");
  assert.equal(engineAction(engine("0.1.6"), "0.1.7", false, "linux"), "leave");
});

const built = (daemonVersion: string, buildId: string | undefined, pid = 10) => ({ daemonVersion, capabilities: ["upg1"], pid, buildId });

test("an engine is relabeled only when its build id and the bundled binary's are both there and equal", () => {
  assert.equal(engineAction(built("0.1.6", "aaaa1111"), "0.1.7", true, "linux", "aaaa1111"), "relabel");
  assert.equal(engineAction(built("0.1.6", "aaaa1111"), "0.1.7", true, "win32", "aaaa1111"), "relabel");
  assert.equal(engineAction(built("0.1.6", "aaaa1111"), "0.1.7", true, "linux", "bbbb2222"), "upgrade", "another engine");
  assert.equal(engineAction(built("0.1.6", "aaaa1111"), "0.1.7", true, "linux", null), "upgrade", "a dev or dirty bundle");
  assert.equal(engineAction(built("0.1.6", undefined), "0.1.7", true, "linux", "aaaa1111"), "upgrade", "an engine from before ids");
  assert.equal(engineAction(built("0.1.6", "aaaa1111"), "0.1.7", false, "linux", "aaaa1111"), "leave", "a dev run's");
  assert.equal(engineAction(built("0.1.7", "aaaa1111"), "0.1.7", true, "linux", "bbbb2222"), "current");
});

test("the update dialog says whether the engine restarts only when the feed and the running engine both have an id", () => {
  assert.equal(updateEngineLine("aaaa1111", "aaaa1111"), "kept");
  assert.equal(updateEngineLine("aaaa1111", "bbbb2222"), "upgraded");
  assert.equal(updateEngineLine(undefined, "aaaa1111"), null, "a feed from before ids");
  assert.equal(updateEngineLine(null, "aaaa1111"), null);
  assert.equal(updateEngineLine("aaaa1111", null), null, "a local engine");
  assert.equal(updateEngineLine(12345678, "12345678"), null, "not an id");
});

test("an AppImage's engine runs from a copy in the data root", () => {
  const root = mkdtempSync(join(tmpdir(), "engine-upgrade-"));
  try {
    const mount = join(root, "mount");
    mkdirSync(mount);
    writeFileSync(join(mount, "cs-engine"), "engine-1");
    writeFileSync(join(mount, "slate"), "slate-1");
    const data = join(root, "data");
    const bundled = join(mount, "cs-engine");
    assert.equal(stableEngine(bundled, data, "0.1.7", {}, "linux"), bundled, "not an AppImage");
    assert.equal(stableEngine(bundled, data, "0.1.7", { APPIMAGE: "/x.AppImage" }, "darwin"), bundled);
    const copied = stableEngine(bundled, data, "0.1.7", { APPIMAGE: "/x.AppImage" }, "linux");
    assert.equal(copied, join(engineHome(data, "0.1.7"), "cs-engine"));
    assert.equal(readFileSync(copied, "utf8"), "engine-1");
    assert.equal(readFileSync(join(engineHome(data, "0.1.7"), "slate"), "utf8"), "slate-1", "the agent shipped beside it comes too");
    assert.equal(statSync(copied).mode & 0o111, 0o111, "it can be run");

    stableEngine(bundled, data, "0.1.8", { APPIMAGE: "/x.AppImage" }, "linux");
    pruneEngines(data, "0.1.8");
    assert.ok(!existsSync(engineHome(data, "0.1.7")), "an older build's copy goes");
    assert.ok(existsSync(join(engineHome(data, "0.1.8"), "cs-engine")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an AppImage's engine copy is kept by build id, so a relabel's prune leaves the running engine's file", () => {
  const root = mkdtempSync(join(tmpdir(), "engine-upgrade-"));
  try {
    const mount = join(root, "mount");
    mkdirSync(mount);
    writeFileSync(join(mount, "cs-engine"), "engine-1");
    const data = join(root, "data");
    const bundled = join(mount, "cs-engine");
    const appImage = { APPIMAGE: "/x.AppImage" };
    assert.equal(engineFolder("0.1.7", "aaaa1111"), "build-aaaa1111");
    assert.equal(engineFolder("0.1.7", null), "0.1.7", "by version with no id");

    // 0.1.7 runs from its build's folder; 0.1.8 is the same build.
    const running = stableEngine(bundled, data, engineFolder("0.1.7", "aaaa1111"), appImage, "linux");
    const next = stableEngine(bundled, data, engineFolder("0.1.8", "aaaa1111"), appImage, "linux");
    assert.equal(next, running, "the same file");
    stableEngine(bundled, data, engineFolder("0.1.6", null), appImage, "linux");
    pruneEngines(data, engineFolder("0.1.8", "aaaa1111"));
    assert.ok(existsSync(running), "the running engine's file stays");
    assert.ok(!existsSync(engineHome(data, "0.1.6")), "an older build's copy goes");

    // An engine change: the new build's own folder, and the old one goes once it is current.
    writeFileSync(join(mount, "cs-engine"), "engine-2!");
    const changed = stableEngine(bundled, data, engineFolder("0.1.9", "bbbb2222"), appImage, "linux");
    assert.notEqual(changed, running);
    pruneEngines(data, engineFolder("0.1.9", "bbbb2222"));
    assert.ok(!existsSync(running));
    assert.equal(readFileSync(changed, "utf8"), "engine-2!");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function relabeling(bundled: string | null, answers: Record<string, Asked[]> = {}) {
  const asked: { type: string; [k: string]: unknown }[] = [];
  const relabeled: string[] = [];
  let changes = 0;
  const k = keepEngineCurrent({
    appVersion: "0.1.7",
    executable: "/data/engine/build-aaaa1111/cs-engine",
    dataDir: join(tmpdir(), "engine-upgrade-none"),
    replaces: true,
    platform: "linux",
    bundledBuildId: async () => bundled,
    relabeled: (version) => relabeled.push(version),
    changed: () => changes++,
    ask: async (body) => {
      asked.push(body);
      return answers[body.type]?.shift() ?? { type: "ok", state: body.type === "relabel" ? "relabeled" : "waiting" };
    },
    log: () => {},
  });
  return { k, asked, relabeled, changes: () => changes };
}

test("an update with the same engine relabels it: no upgrade, nothing restarted, and it counts as this build", async () => {
  const { k, asked, relabeled, changes } = relabeling("aaaa1111");
  k.connected(built("0.1.6", "aaaa1111"));
  assert.equal(k.behind(), null, "no update shown while the ids are compared");
  await settle();
  assert.deepEqual(asked, [{ type: "relabel", version: "0.1.7", buildId: "aaaa1111" }]);
  assert.deepEqual(relabeled, ["0.1.7"]);
  assert.equal(k.behind(), null);
  assert.equal(k.update(), null);
  assert.ok(!k.upgrading(), "never waited for as an exec");
  assert.ok(changes() > 0, "the status is told");
  await k.updateNow();
  assert.equal(asked.length, 1, "nothing more to do");
  // Its next welcome says the new version.
  k.connected(built("0.1.7", "aaaa1111"));
  assert.equal(asked.length, 1);
});

test("if the feed said unchanged but the bundled binary's id differs, the engine upgrades", async () => {
  const { k, asked, relabeled } = relabeling("bbbb2222");
  k.connected(built("0.1.6", "aaaa1111"));
  await settle();
  assert.deepEqual(
    asked.map((a) => a.type),
    ["upgrade"],
  );
  assert.deepEqual(relabeled, []);
  assert.equal(k.behind(), "0.1.6");
  k.connected(null);
});

test("a dev or dirty bundle, an engine without an id, or a refused relabel all upgrade as before", async () => {
  const dirty = relabeling(null);
  dirty.k.connected(built("0.1.6", "aaaa1111"));
  await settle();
  assert.deepEqual(
    dirty.asked.map((a) => a.type),
    ["upgrade"],
  );
  dirty.k.connected(null);

  const old = relabeling("aaaa1111");
  old.k.connected(built("0.1.6", undefined));
  await settle();
  assert.deepEqual(
    old.asked.map((a) => a.type),
    ["upgrade"],
  );
  old.k.connected(null);

  const refused = relabeling("aaaa1111", { relabel: [{ refused: "an upgrade is under way", code: "relabelRefused" }] });
  refused.k.connected(built("0.1.6", "aaaa1111"));
  await settle();
  assert.deepEqual(
    refused.asked.map((a) => a.type),
    ["relabel", "upgrade"],
  );
  assert.deepEqual(refused.relabeled, []);
  refused.k.connected(null);
});

test("an engine gone while its id is compared is neither relabeled nor upgraded", async () => {
  let answer: (id: string) => void = () => {};
  const asked: string[] = [];
  const k = keepEngineCurrent({
    appVersion: "0.1.7",
    executable: "/x",
    dataDir: join(tmpdir(), "engine-upgrade-none"),
    replaces: true,
    platform: "linux",
    bundledBuildId: () => new Promise((done) => (answer = done)),
    ask: async (body) => {
      asked.push(body.type);
      return { type: "ok" };
    },
    log: () => {},
  });
  k.connected(built("0.1.6", "aaaa1111"));
  k.connected(null);
  answer("aaaa1111");
  await settle();
  assert.deepEqual(asked, []);
});

function keeper(answers: Record<string, Asked[]>, clock = { t: 0 }, confirm?: boolean[]) {
  const asked: { type: string; [k: string]: unknown }[] = [];
  const offers: number[] = [];
  const k = keepEngineCurrent(
    {
      appVersion: "0.1.7",
      executable: "/data/engine/0.1.7/cs-engine",
      dataDir: join(tmpdir(), "engine-upgrade-none"),
      replaces: true,
      platform: "linux",
      idlePollMs: 5,
      ask: async (body) => {
        asked.push(body);
        return answers[body.type]?.shift() ?? { type: "ok" };
      },
      confirmRestart: confirm
        ? async (running) => {
            offers.push(running);
            return confirm.shift() ?? false;
          }
        : undefined,
      log: () => {},
    },
    () => clock.t,
  );
  return { k, asked, offers };
}

const settle = (ms = 30) => new Promise((done) => setTimeout(done, ms));

test("an older engine that can is asked to upgrade, and its going away is expected for a while", async () => {
  const clock = { t: 0 };
  const { k, asked } = keeper({ upgrade: [{ type: "ok", state: "waiting" }] }, clock);
  k.connected(engine("0.1.6"));
  await settle();
  assert.deepEqual(asked, [{ type: "upgrade", executable: "/data/engine/0.1.7/cs-engine", version: "0.1.7" }]);
  k.connected(null);
  assert.ok(k.upgrading(), "no engine is started while it execs");
  clock.t = UPGRADE_GRACE_MS + 1;
  assert.ok(!k.upgrading(), "one that never comes back counts as lost");
  clock.t = 0;
  k.connected(engine("0.1.7"));
  assert.ok(!k.upgrading());
});

test("one that cannot is restarted once nothing runs in it", async () => {
  const { k, asked } = keeper({
    upgrade: [{ refused: "no", code: "upgradeUnsupported" }],
    list: [{ type: "sessions", sessions: [{ running: true }] }, { type: "sessions", sessions: [{ running: false }] }],
  });
  k.connected(engine("0.1.6"));
  await settle(60);
  assert.deepEqual(
    asked.map((a) => a.type),
    ["upgrade", "list", "list", "shutdown"],
  );
  k.connected(null);
});

test("with sessions running, the operator is asked once whether to restart it now", async () => {
  const busy = { type: "sessions", sessions: [{ running: true }, { running: true }] };
  const yes = keeper({ list: [busy] }, { t: 0 }, [true]);
  yes.k.connected(engine("0.1.5", []));
  await settle();
  assert.deepEqual(yes.offers, [2]);
  assert.deepEqual(
    yes.asked.map((a) => a.type),
    ["list", "shutdown"],
    "Apply now stops it though agents run",
  );
  yes.k.connected(null);

  const no = keeper({ list: [busy, busy, busy, { type: "sessions", sessions: [] }] }, { t: 0 }, [false]);
  no.k.connected(engine("0.1.5", []));
  await settle(60);
  assert.deepEqual(no.offers, [2], "Not now is not asked again");
  assert.deepEqual(no.asked.map((a) => a.type).slice(-2), ["list", "shutdown"], "it still restarts once idle");
  no.k.connected(null);
});

test("an engine with no upgrade at all is never asked for one", async () => {
  const { k, asked } = keeper({ list: [{ type: "sessions", sessions: [] }] });
  k.connected(engine("0.1.5", []));
  await settle();
  assert.deepEqual(
    asked.map((a) => a.type),
    ["list", "shutdown"],
  );
  k.connected(null);
});

test("the tray's Update engine is offered only for an engine behind this build, and upgrades it in place", async () => {
  const { k, asked } = keeper({});
  assert.equal(k.behind(), null, "no engine yet");
  k.connected(engine("0.1.7"));
  assert.equal(k.behind(), null, "already this build");
  await k.updateNow();
  assert.equal(asked.length, 0, "nothing to do");

  k.connected(engine("0.1.6"));
  assert.equal(k.behind(), "0.1.6");
  await settle();
  await k.updateNow();
  assert.deepEqual(
    asked.map((a) => a.type),
    ["upgrade", "upgrade"],
    "asked again, now",
  );
  k.connected(null);
  assert.equal(k.behind(), null, "no engine, nothing to update");
});

test("Update engine restarts one that cannot upgrade in place now, asking first while sessions run", async () => {
  const busy = { type: "sessions", sessions: [{ running: true }] };
  // Its own look finds it busy and is put off; the tray asks again and is told yes.
  const { k, asked, offers } = keeper({ list: [busy, busy] }, { t: 0 }, [false, true]);
  k.connected(engine("0.1.5", []));
  await settle(2);
  await k.updateNow();
  assert.deepEqual(offers, [1, 1]);
  assert.deepEqual(asked.map((a) => a.type).slice(-1), ["shutdown"]);
  k.connected(null);
});

test("an upgrade that waits is asked again for what it waits on, which the update says until the new engine is up", async () => {
  let changes = 0;
  const answers: Asked[] = [
    { type: "ok", state: "waiting", waitingOn: "an agent is finishing a turn" },
    { type: "ok", state: "waiting", waitingOn: "an agent waits for your answer" },
  ];
  const asked: string[] = [];
  const k = keepEngineCurrent({
    appVersion: "0.1.7",
    executable: "/data/engine/0.1.7/cs-engine",
    dataDir: join(tmpdir(), "engine-upgrade-none"),
    replaces: true,
    platform: "linux",
    upgradePollMs: 10,
    ask: async (body) => {
      asked.push(body.type);
      return answers.shift() ?? { type: "ok", state: "waiting" };
    },
    changed: () => changes++,
    log: () => {},
  });
  k.connected(engine("0.1.6"));
  await settle(2);
  assert.deepEqual(k.update(), { from: "0.1.6", to: "0.1.7", inPlace: true, waitingOn: "an agent is finishing a turn" });
  await settle(40);
  assert.ok(asked.length >= 3, "asked again while it waits");
  assert.equal(k.update()?.waitingOn, null, "nothing said: about to hand over");
  assert.ok(changes >= 3, "each change is told");
  // The exec: gone, then back as this build.
  k.connected(null);
  assert.equal(k.update(), null);
  const before = asked.length;
  await settle(30);
  assert.equal(asked.length, before, "not asked while it is away");
  k.connected(engine("0.1.7"));
  assert.equal(k.update(), null, "on this build: no update");
});

test("an engine that cannot update in place shows a restart, with nothing it waits on", async () => {
  const { k } = keeper({ upgrade: [{ refused: "no", code: "upgradeUnsupported" }], list: [{ type: "sessions", sessions: [{ running: true }] }] });
  k.connected(engine("0.1.6"));
  await settle(2);
  assert.deepEqual(k.update(), { from: "0.1.6", to: "0.1.7", inPlace: false, waitingOn: null });
  k.connected(null);
});

test("a dev run's engine, which the app leaves be, is never offered an update", () => {
  const k = keepEngineCurrent({ appVersion: "0.1.7", executable: "", dataDir: "", replaces: false, ask: async () => ({ type: "ok" }), log: () => {} });
  k.connected(engine("0.1.6"));
  assert.equal(k.behind(), null);
});
