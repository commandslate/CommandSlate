// A host's terminals as this window lists them (env1).
import assert from "node:assert/strict";
import { test } from "node:test";

import type { SessionInfo } from "../../engine/wire.ts";
import { HostSpaces, hostSessionsHere } from "./remoteSessions.ts";

const LOCAL_SPACE = "/Users/me/Library/commandslate/workspaces/acme";
const HOST_SPACE = "/home/me/.local/share/commandslate/workspaces/acme-1";

const session = (sessionId: string, boardDir: string, paneId = "deck-term-t-remote-1"): SessionInfo => ({
  sessionId,
  key: { boardDir, paneId },
  pid: 1,
  running: true,
  bufferedBytes: 0,
  startedAt: "2026-12-10T00:00:00Z",
  label: "Terminal 1",
  attached: false,
  kind: "pty",
});

test("a host's terminals of a space of here are filed under this computer's folder for it", () => {
  const spaces = new HostSpaces();
  spaces.learn("env-laptop", `${HOST_SPACE}/`, LOCAL_SPACE);
  const here = hostSessionsHere([session("s1", HOST_SPACE), session("s2", "/home/me/other-space", "desktop-term-x")], (dir) => spaces.localOf("env-laptop", dir));
  assert.deepEqual(
    here.map((s) => [s.sessionId, s.key.boardDir, s.key.paneId]),
    [["s1", LOCAL_SPACE, "deck-term-t-remote-1"]],
  );
});

test("a host's spaces are its own: another host's folder of the same name is not one of here", () => {
  const spaces = new HostSpaces();
  spaces.learn("env-laptop", HOST_SPACE, LOCAL_SPACE);
  assert.equal(spaces.localOf("env-desk", HOST_SPACE), undefined);
  assert.deepEqual(spaces.hosts(), ["env-laptop"]);
  spaces.forget("env-laptop");
  assert.equal(spaces.localOf("env-laptop", HOST_SPACE), undefined);
});
