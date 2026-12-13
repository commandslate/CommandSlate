import assert from "node:assert/strict";
import { test } from "node:test";

import type { ShipPlan } from "../store.ts";
import { hostCheckFailed, shipReason } from "./shipText.ts";

const local: ShipPlan = {
  type: "shipPlan",
  primary: { kind: "mergeLocal", enabled: true },
  menu: [
    { kind: "openPr", enabled: false, reason: { kind: "hostUnchecked" } },
    { kind: "pushToMain", enabled: true },
    { kind: "mergeLocal", enabled: true },
  ],
  target: "main",
  hostChecked: false,
};

test("a local plan's request step says the host is being checked", () => {
  assert.equal(shipReason(local.menu[0]!, local), "Checking GitHub or GitLab for a request…");
});

test("a failed host check turns only the unchecked request step into a failed check", () => {
  const failed = hostCheckFailed(local);
  assert.deepEqual(failed.menu[0]!.reason, { kind: "prCheckFailed" });
  assert.equal(shipReason(failed.menu[0]!, failed), "Could not check for an open request.");
  // The local steps the diff offers are untouched.
  assert.deepEqual(failed.menu.slice(1), local.menu.slice(1));
  assert.deepEqual(failed.primary, local.primary);
});
