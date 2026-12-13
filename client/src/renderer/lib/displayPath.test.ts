// Paths as labels never show an account name.
import assert from "node:assert/strict";
import { test } from "node:test";

import { homeRelative } from "./displayPath.ts";

test("the machine's own home shows as ~", () => {
  assert.equal(homeRelative("/opt/me/code/api", "/opt/me"), "~/code/api");
  assert.equal(homeRelative("/opt/me", "/opt/me"), "~");
});

test("a home on another computer shows as ~, its account name hidden", () => {
  assert.equal(homeRelative("/Users/sample/CommandSlate/repos/acme/api"), "~/CommandSlate/repos/acme/api");
  assert.equal(homeRelative("/home/sample/.cs/wt/a1b2"), "~/.cs/wt/a1b2");
  assert.equal(homeRelative("/root/src"), "~/src");
  assert.equal(homeRelative("C:\\Users\\sample\\src\\api"), "~/src/api");
  assert.equal(homeRelative("/Users/sample"), "~");
});

test("a path outside any home is left as it is", () => {
  assert.equal(homeRelative("/srv/repos/api"), "/srv/repos/api");
  assert.equal(homeRelative("/Users"), "/Users");
  assert.equal(homeRelative("/Users/Shared/api"), "/Users/Shared/api");
});
