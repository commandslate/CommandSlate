import "../../test/dom.ts";

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";

import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { MessageProcessor, STRICT_VALIDATION, type ProcessableMessage } from "@a2ui/web_core/v1_0";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { deckCatalog } from "../_lib/catalog.ts";
import { createSurfaceOf } from "../_lib/envelope.ts";
import { pluginSurfaceId } from "../_lib/limits.ts";
import { SHOWCASE } from "./Showcase.specs.ts";

/** The engine's plugin guard reads the same specs from here (rust/engine/src/mcp_server/showcase_fixtures.rs). */
const FIXTURES = new URL("./Showcase.fixtures.json", import.meta.url);

/** [spec] on the strict processor a panel uses, with every error it reported. */
function build(spec: (typeof SHOWCASE)[number]) {
  const errors: string[] = [];
  const processor = new MessageProcessor<ReactCatalogComponent>([deckCatalog], () => {}, {
    version: "v1.0",
    validationConfig: STRICT_VALIDATION,
    reportErrorsOnly: true,
    errorHandler: (e) => void errors.push(e.error.path ? `${e.error.path}: ${e.error.message}` : e.error.message),
  });
  processor.processMessages([createSurfaceOf(spec.id, spec.components, spec.dataModel) as unknown as ProcessableMessage]);
  return { processor, surface: processor.getSurface(pluginSurfaceId(spec.id)), errors };
}

test("there are at least twelve showcase plugins, each with its own id", () => {
  assert.ok(SHOWCASE.length >= 12, `only ${SHOWCASE.length}`);
  assert.equal(new Set(SHOWCASE.map((s) => s.id)).size, SHOWCASE.length);
});

test("the validation is strict: a property a component doesn't declare is refused", () => {
  const [first] = SHOWCASE;
  const made = build({ ...first, components: first.components.map((c) => (c.id === "root" ? { ...c, colour: "red" } : c)) });
  assert.notDeepEqual(made.errors, []);
  made.processor.dispose();
});

for (const spec of SHOWCASE) {
  test(`showcase ${spec.id}: passes the deck catalog's strict validation and draws`, async () => {
    const made = build(spec);
    assert.deepEqual(made.errors, []);
    assert.ok(made.surface, "no surface");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(A2uiSurface, { surface: made.surface! })));
      assert.ok(host.textContent!.length > 0, "drew nothing");
    } finally {
      await act(async () => root.unmount());
      host.remove();
      made.processor.dispose();
    }
  });
}

test("the engine's fixtures are the showcase specs (UPDATE_FIXTURES=1 npm test writes them)", () => {
  const now = JSON.stringify(SHOWCASE, null, 2) + "\n";
  if (process.env.UPDATE_FIXTURES === "1") writeFileSync(FIXTURES, now);
  assert.equal(readFileSync(FIXTURES, "utf8"), now, "Showcase.fixtures.json is stale: run UPDATE_FIXTURES=1 npm test");
});
