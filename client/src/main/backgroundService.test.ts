// The background service against a stand-in system: a scratch home, and a
// systemctl and launchctl that only write down what they were asked.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { launchAgent, refreshService, serviceFile, serviceState, setService, systemdUnit, unitName, windowsCommand, type ServiceHost } from "./backgroundService.ts";

let home = "";
let asked: string[] = [];
let enabled = false;
let refuse = "";

const spec = { dataDir: "/data/command slate", executable: "/data/engine/build-1/cs-engine", appVersion: "1.2.3" };

function host(platform: string, answers: Record<string, string> = {}): ServiceHost {
  return {
    platform,
    env: {},
    home,
    uid: 501,
    run: async (program, args) => {
      const line = [program, ...args].join(" ");
      asked.push(line);
      if (refuse && line.includes(refuse)) return { ok: false, out: "Access denied" };
      if (line.includes(" enable ")) enabled = true;
      if (line.includes(" disable ")) enabled = false;
      if (line.includes("is-enabled")) return { ok: enabled, out: enabled ? "enabled" : "disabled" };
      const answer = Object.keys(answers).find((key) => line.includes(key));
      return { ok: true, out: answer ? answers[answer]! : "" };
    },
  };
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "cs-service-"));
  asked = [];
  enabled = false;
  refuse = "";
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test("the background service is off until switched on, and leaves nothing behind when switched off", async () => {
  const linux = host("linux");
  assert.deepEqual(await serviceState(spec, linux), { supported: true, on: false });
  assert.deepEqual(await setService(true, spec, linux), { supported: true, on: true });
  const file = serviceFile(spec.dataDir, linux)!;
  assert.equal(readFileSync(file, "utf8"), systemdUnit(spec));
  assert.deepEqual(await setService(false, spec, linux), { supported: true, on: false });
  assert.deepEqual(readdirSync(dirname(file)), []);
  // The engine that runs, with the agents in it, is never started twice nor stopped.
  assert.deepEqual(asked.filter((line) => /--now|\b(start|stop|restart|kill)\b/.test(line)), []);
});

test("the background service shows what the system says, not what was last asked", async () => {
  const linux = host("linux");
  await setService(true, spec, linux);
  enabled = false;
  assert.equal((await serviceState(spec, linux)).on, false);
});

test("the background service takes back what it wrote when the system refuses", async () => {
  refuse = "--user enable";
  await assert.rejects(setService(true, spec, host("linux")), /Access denied/);
  assert.equal(existsSync(serviceFile(spec.dataDir, host("linux"))!), false);
});

test("the background service follows an update to the new engine, and installs nothing where it was off", async () => {
  const linux = host("linux");
  const updated = { ...spec, executable: "/data/engine/build-2/cs-engine", appVersion: "1.3.0" };
  await refreshService(updated, linux);
  const file = serviceFile(spec.dataDir, linux)!;
  assert.equal(existsSync(file), false);
  await setService(true, spec, linux);
  await refreshService(updated, linux);
  const unit = readFileSync(file, "utf8");
  assert.ok(unit.includes("build-2"));
  assert.ok(!unit.includes("build-1"));
  assert.ok(unit.includes('"--app-version" "1.3.0"'));
  assert.equal(asked.at(-1), "systemctl --user daemon-reload");
});

test("the background service never points at an AppImage's mount, which goes with the app", async () => {
  const mounted = { ...host("linux"), env: { APPDIR: "/tmp/.mount_abc" } };
  const inside = { ...spec, executable: "/tmp/.mount_abc/resources/cs-engine" };
  assert.equal((await serviceState(inside, mounted)).supported, false);
  await assert.rejects(setService(true, inside, mounted));
});

test("the background service does not unload a launch agent whose engine runs", async () => {
  const running = host("darwin", { "launchctl print gui": "\tstate = running\n\tpid = 4242\n" });
  await setService(true, spec, running);
  assert.equal((await setService(false, spec, running)).on, false);
  assert.equal(asked.some((line) => line.includes("bootout")), false);
  const idle = host("darwin", { "launchctl print gui": "\tstate = not running\n" });
  await setService(true, spec, idle);
  await setService(false, spec, idle);
  assert.equal(asked.some((line) => line.includes("bootout")), true);
});

test("the background service keeps awkward paths whole in every form", () => {
  const awkward = { ...spec, dataDir: '/home/k/100% "mine" $HOME', executable: "/opt/A&B/cs-engine" };
  assert.ok(systemdUnit(awkward).includes('"--data-dir" "/home/k/100%% \\"mine\\" $$HOME"'));
  assert.ok(launchAgent(awkward).includes("<string>/opt/A&amp;B/cs-engine</string>"));
  assert.ok(windowsCommand({ ...spec, dataDir: "C:\\Data Dir\\" }).includes('"--data-dir" "C:\\Data Dir\\\\"'));
  assert.notEqual(unitName("/a"), unitName("/b"));
});
