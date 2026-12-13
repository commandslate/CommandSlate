import assert from "node:assert/strict";
import { test } from "node:test";

import { l10n } from "../l10n.ts";
import { installSteps, micProblem, runtimeMissingReason } from "./problems.ts";

const v = l10n.voice;

test("a missing runtime in an install says reinstall, on every OS that ships one", () => {
  for (const os of ["linux", "darwin", "win32"]) {
    const reason = runtimeMissingReason(os, true);
    assert.equal(reason, v.runtimeMissingInstalled);
    assert.doesNotMatch(reason, /not available/);
  }
});

test("a missing runtime in a checkout names the script that stages it", () => {
  assert.match(runtimeMissingReason("linux", false), /tool\/fetch_whisper\.sh/);
  assert.match(runtimeMissingReason("darwin", false), /tool\/fetch_whisper\.sh/);
  assert.match(runtimeMissingReason("win32", false), /tool\/fetch_whisper\.ps1/);
});

test("Linux is never told speech to text is unsupported", () => {
  assert.doesNotMatch(runtimeMissingReason("linux", true), /linux/i);
  assert.doesNotMatch(runtimeMissingReason("linux", false), /not available on/);
  assert.match(runtimeMissingReason("freebsd", true), /not available on freebsd/);
});

test("the install steps fit the OS and whether this is a checkout", () => {
  assert.equal(installSteps("linux", true).text, v.installStepsLinux);
  assert.equal(installSteps("darwin", true).text, v.installStepsMac);
  assert.equal(installSteps("win32", true).text, v.installStepsWindows);
  assert.equal(installSteps("linux", true).command, undefined);
  assert.equal(installSteps("linux", false).command, "tool/fetch_whisper.sh");
  assert.match(installSteps("win32", false).command ?? "", /fetch_whisper\.ps1/);
});

test("a refused mic sends macOS and Windows to privacy settings; anything else to sound settings", () => {
  assert.deepEqual(micProblem("darwin", true), { message: v.micDeniedMac, fix: "privacySettings" });
  assert.deepEqual(micProblem("win32", true), { message: v.micDeniedWindows, fix: "privacySettings" });
  assert.equal(micProblem("linux", true).fix, "soundSettings");
  assert.equal(micProblem("linux", false, "NotReadableError").message, v.couldNotOpenMicWhy("NotReadableError"));
  assert.equal(micProblem("darwin", false).fix, "soundSettings");
});
