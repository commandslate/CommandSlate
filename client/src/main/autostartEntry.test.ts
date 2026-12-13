import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { autostartEntry, autostartFile, execWord } from "./autostartEntry.ts";

test("the autostart launcher goes in the desktop's config folder", () => {
  assert.equal(autostartFile("commandslate", {}, "/home/kit"), join("/home/kit", ".config", "autostart", "commandslate.desktop"));
  assert.equal(autostartFile("commandslate", { XDG_CONFIG_HOME: "/cfg" }, "/home/kit"), join("/cfg", "autostart", "commandslate.desktop"));
  assert.equal(autostartFile("commandslate", { XDG_CONFIG_HOME: "  " }, "/home/kit"), join("/home/kit", ".config", "autostart", "commandslate.desktop"));
});

test("an executable's path survives the Exec line whatever is in it", () => {
  assert.equal(execWord("/opt/CommandSlate/commandslate-react"), '"/opt/CommandSlate/commandslate-react"');
  assert.equal(execWord("/home/kit/Apps/Command Slate.AppImage"), '"/home/kit/Apps/Command Slate.AppImage"');
  assert.equal(execWord('/a/"b"/$c/`d`/e\\f/100%'), '"/a/\\"b\\"/\\$c/\\`d\\`/e\\\\f/100%%"');
});

test("the launcher names the app and runs it with no terminal", () => {
  const lines = autostartEntry("CommandSlate", "/opt/CommandSlate/commandslate-react").split("\n");
  assert.equal(lines[0], "[Desktop Entry]");
  assert.ok(lines.includes("Type=Application"));
  assert.ok(lines.includes("Name=CommandSlate"));
  assert.ok(lines.includes('Exec="/opt/CommandSlate/commandslate-react"'));
  assert.ok(lines.includes("Terminal=false"));
});
