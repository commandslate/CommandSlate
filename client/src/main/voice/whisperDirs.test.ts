import assert from "node:assert/strict";
import { test } from "node:test";

import { installedWhisperDirs, whisperSearchDirs, whisperTarget } from "./whisperDirs.ts";

const base = { arch: "x64", repoRoots: ["/src/command-slate"], home: "/home/dev" };

test("a packaged app looks only in its own resources", () => {
  for (const platform of ["linux", "darwin", "win32"] as const) {
    assert.deepEqual(whisperSearchDirs({ ...base, platform, packaged: true, resourcesPath: "/opt/CommandSlate (React)/resources" }), [
      "/opt/CommandSlate (React)/resources/whisper",
    ]);
  }
});

test("a dev run on Linux tries the checkout's staging dir, then an installed app's runtime", () => {
  assert.deepEqual(whisperSearchDirs({ ...base, platform: "linux", packaged: false }), [
    "/src/command-slate/assets/whisper/linux-x64",
    "/opt/CommandSlate/resources/whisper",
    "/opt/CommandSlate Nightly/resources/whisper",
    "/opt/CommandSlate (React)/resources/whisper",
    "/opt/CommandSlate Nightly (React)/resources/whisper",
  ]);
});

test("a dev run on macOS tries the checkout, then the installed app bundles", () => {
  const dirs = whisperSearchDirs({ ...base, arch: "arm64", platform: "darwin", packaged: false });
  assert.equal(dirs[0], "/src/command-slate/assets/whisper/macos-arm64");
  assert.deepEqual(dirs.slice(1, 5), [
    "/Applications/CommandSlate.app/Contents/Resources/whisper",
    "/Applications/CommandSlate Nightly.app/Contents/Resources/whisper",
    "/Applications/CommandSlate (React).app/Contents/Resources/whisper",
    "/Applications/CommandSlate Nightly (React).app/Contents/Resources/whisper",
  ]);
  assert.ok(dirs.includes("/home/dev/Applications/CommandSlate.app/Contents/Resources/whisper"));
});

test("every checkout is tried before any installed app, without repeats", () => {
  const dirs = whisperSearchDirs({ ...base, repoRoots: ["/a", "/b", "/a"], platform: "linux", packaged: false });
  assert.deepEqual(dirs.slice(0, 2), ["/a/assets/whisper/linux-x64", "/b/assets/whisper/linux-x64"]);
  assert.equal(new Set(dirs).size, dirs.length);
});

test("the staging target follows the OS and arch", () => {
  assert.equal(whisperTarget("linux", "x64"), "linux-x64");
  assert.equal(whisperTarget("darwin", "arm64"), "macos-arm64");
  assert.equal(whisperTarget("darwin", "x64"), "macos-x64");
  assert.equal(whisperTarget("win32", "x64"), "windows-x64");
  assert.deepEqual(installedWhisperDirs("win32", "C:\\Users\\dev"), []);
});
