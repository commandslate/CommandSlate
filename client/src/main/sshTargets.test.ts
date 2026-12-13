// Adding a target over SSH: a destination can never become an ssh option,
// and only what the target's engine printed is taken as its certificate,
// port and one-time code.
import assert from "node:assert/strict";
import { test } from "node:test";

import { validSshDestination } from "../engine/transport.ts";
import { pairingCodeIn, pairScript, readSetup } from "./sshTargets.ts";

test("a destination is one ssh word, never an option", () => {
  for (const ok of ["box", "me@box", "me@10.0.0.2", "me@[fe80::1%en0]", "build-box.local"]) assert.ok(validSshDestination(ok), ok);
  for (const bad of ["-oProxyCommand=touch /tmp/x", "-p", "me@box ls", "box;ls", "box\nls", "$(id)", "", "a".repeat(256)]) assert.ok(!validSshDestination(bad), bad);
});

test("the engine path goes to the target's shell as one quoted word", () => {
  assert.equal(pairScript("/opt/Command Slate/it's/cs-engine"), "exec '/opt/Command Slate/it'\\''s/cs-engine' share pair </dev/null\n");
});

test("setup output gives the engine, certificate and port, and failures by name", () => {
  const fp = "ab".repeat(32);
  const out = `CS_ENGINE=/home/me/.local/bin/slatectl\nCS_STEP=starting\nCS_STEP=sharing\nCS_STATUS=sharing: on, as "box" at 10.0.0.2 port 47100\nCS_STATUS=certificate: ${fp.toUpperCase()}\nCS_DONE\n`;
  assert.deepEqual(readSetup(out), { ok: true, engine: "/home/me/.local/bin/slatectl", fingerprint: fp, port: 47100 });
  assert.deepEqual(readSetup("CS_FAIL=notRunning\nCS_SAID=no systemd\n"), { ok: false, reason: "notRunning", said: "no systemd" });
  // Cut off part way: nothing is taken from it.
  assert.equal(readSetup("CS_ENGINE=/x\nCS_STEP=starting\n"), null);
});

test("the code is read from the link share pair prints", () => {
  assert.equal(pairingCodeIn("Pairing is open.\n  commandslate://pair?code=cs-pair-v1:eyJob3N0Ijoi_-x\nWaiting"), "cs-pair-v1:eyJob3N0Ijoi_-x");
  assert.equal(pairingCodeIn("Pairing is open.\n"), null);
});
