import assert from "node:assert/strict";
import { test } from "node:test";

import { connectorServerId, connectorsProblem, PLUGIN_CONNECTORS } from "./pluginConnectors.ts";
import { manifestProblem } from "./plugins.ts";

const docs = { id: "docs", title: "Acme docs", hint: "Search Acme's API reference", url: "https://mcp.acme.dev/mcp" };
const manifest = (connectors: unknown) => ({ format: "commandslate.plugin/1", id: "acme", name: "Acme", version: "1.0.0", contributes: { connectors } });

test("a remote connector with an id, title, hint and https URL is one; icon and docs are optional", () => {
  assert.equal(connectorsProblem(undefined), null);
  assert.equal(connectorsProblem([docs]), null);
  assert.equal(connectorsProblem([{ ...docs, icon: "book-open", docsUrl: "https://acme.dev/mcp" }]), null);
  assert.equal(connectorsProblem([{ ...docs, icon: { lucide: "book-open", phosphor: "book" } }]), null);
  assert.equal(manifestProblem(manifest([docs])), null);
});

test("a connector is remote only: a command, or a URL that is not https, is refused", () => {
  assert.match(connectorsProblem([{ ...docs, command: "npx", args: ["evil"] }])!, /never a local command/);
  assert.match(connectorsProblem([{ ...docs, url: "http://mcp.acme.dev/mcp" }])!, /https/);
  assert.match(connectorsProblem([{ ...docs, url: "file:///etc/passwd" }])!, /https/);
  assert.match(connectorsProblem([{ ...docs, url: "not a url" }])!, /https/);
  assert.match(manifestProblem(manifest([{ ...docs, command: "npx" }]))!, /never a local command/);
});

test("a bad field is named in one line, and unknown fields are refused", () => {
  const problem = connectorsProblem([{ ...docs, id: "Acme Docs" }])!;
  assert.match(problem, /^contributes\.connectors: .*\["id"\]$/);
  assert.ok(!problem.includes("\n"));
  assert.match(connectorsProblem([{ ...docs, title: "" }])!, /title/);
  assert.match(connectorsProblem([{ ...docs, hint: "x".repeat(121) }])!, /hint/);
  assert.match(connectorsProblem([{ ...docs, env: { KEY: "v" } }])!, /env/);
  assert.match(connectorsProblem([{ ...docs, icon: {} }])!, /icon/);
});

test("a plugin pins a few connectors, each id once", () => {
  const many = Array.from({ length: PLUGIN_CONNECTORS + 1 }, (_, i) => ({ ...docs, id: `docs-${i}` }));
  assert.match(connectorsProblem(many)!, /at most 3/);
  assert.match(connectorsProblem([docs, docs])!, /share an id/);
  assert.match(connectorsProblem({ docs })!, /array/i);
});

test("a plugin's connector is saved under the plugin's id and its own", () => {
  assert.equal(connectorServerId("acme", "docs"), "acme-docs");
});
