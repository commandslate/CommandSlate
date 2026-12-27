import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { qrModules } from "./qr.ts";

/** The digest is of a symbol a separate decoder read back, as it did every length from 1 to 412. */
test("a pairing link's symbol is the one a decoder read back", () => {
  const rows = qrModules(`https://desk.tail1234.ts.net/#pair=${"0123456789abcdef".repeat(4)}`)!;
  assert.equal(rows.length, 41);
  const drawn = rows.map((row) => row.map((on) => (on ? 1 : 0)).join("")).join("\n");
  assert.equal(createHash("sha256").update(drawn).digest("hex"), "654e558e4c4c73920bd39217993c297ee9d0a5aca35305cc192d0b049299a10f");
});

test("a text too long for it is refused, not cut", () => {
  assert.ok(qrModules("x".repeat(412)));
  assert.equal(qrModules("x".repeat(413)), null);
});
