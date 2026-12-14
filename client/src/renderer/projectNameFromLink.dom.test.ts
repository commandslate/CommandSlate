import "./test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

// The store reads the bridge as it loads; nothing here asks it anything.
const never = () => new Promise<never>(() => {});
Object.assign(window, {
  commandslate: new Proxy({}, { get: (_, name) => (String(name).startsWith("on") ? () => () => {} : never) }),
});
const { projectNameFromLink } = await import("./store.ts");

test("a cloned repo names its project after the repo", () => {
  assert.equal(projectNameFromLink("https://github.com/acme/rate-limiter"), "Rate Limiter");
  assert.equal(projectNameFromLink("https://gitlab.com/group/sub/billing.git"), "Billing");
  assert.equal(projectNameFromLink("git@github.com:kieran/dotfiles.git"), "Dotfiles");
  assert.equal(projectNameFromLink("https://github.com/acme/rate-limiter/"), "Rate Limiter");
});

test("a repo with a generic name (web, api, app…) names its project after its owner", () => {
  assert.equal(projectNameFromLink("https://github.com/acme/web"), "Acme");
  assert.equal(projectNameFromLink("git@github.com:pixel-forge/API.git"), "Pixel Forge");
  assert.equal(projectNameFromLink("https://gitlab.com/acme/mobile.git"), "Acme");
});

test("with no owner but the host, a generic repo keeps its own name", () => {
  assert.equal(projectNameFromLink("https://example.com/app"), "App");
  assert.equal(projectNameFromLink("git@example.com:server.git"), "Server");
});
