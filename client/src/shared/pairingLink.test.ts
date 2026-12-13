import assert from "node:assert/strict";
import { test } from "node:test";

import { parsePairingCode } from "../engine/transport.ts";
import { isAppLink, pairingCodeOf, pairingLinkOf, pairingPreviewOf } from "./pairingLink.ts";

const fingerprint = "ab".repeat(32);
const codeOf = (fields: Record<string, unknown>) => `cs-pair-v1:${Buffer.from(JSON.stringify(fields)).toString("base64url")}`;
// A host name outside ASCII, and a body whose base64url has both `-` and `_` in it.
const code = codeOf({ host: "192.168.1.20", port: 47221, fingerprint, secret: "s?>~-secret_/+", hostName: "Büro-Laptop", expiresAt: 1_800_000_000_000 });

test("a pairing link carries its code there and back", () => {
  const link = pairingLinkOf(code);
  assert.ok(link.startsWith("commandslate://pair?code="));
  assert.equal(pairingCodeOf(link), code);
  assert.equal(pairingCodeOf(`  ${link}\n`), code);
  assert.equal(pairingCodeOf(link.replace("commandslate://", "CommandSlate:")), code);
});

test("a code that is no link is read as it is", () => {
  assert.equal(pairingCodeOf(` ${code} `), code);
  assert.equal(pairingCodeOf("   "), null);
});

test("a link of this app's that asks for anything else carries no code", () => {
  assert.equal(pairingCodeOf(`commandslate://open?code=${encodeURIComponent(code)}`), null);
  assert.equal(pairingCodeOf("commandslate://pair"), null);
  assert.equal(pairingCodeOf("commandslate://pair?code="), null);
  assert.equal(isAppLink("https://example.com/pair?code=x"), false);
  assert.equal(isAppLink("commandslate://pair?code=x"), true);
});

test("the main process pairs from the link as it does from the code", () => {
  const fromCode = parsePairingCode(code);
  assert.ok(fromCode);
  assert.deepEqual(parsePairingCode(pairingLinkOf(code)), fromCode);
  assert.equal(fromCode.secret, "s?>~-secret_/+");
  assert.equal(parsePairingCode("commandslate://open?code=x"), null);
});

test("the preview names the computer a code pairs with", () => {
  const expected = { hostName: "Büro-Laptop", address: "192.168.1.20:47221", expiresAt: 1_800_000_000_000 };
  assert.deepEqual(pairingPreviewOf(code), expected);
  assert.deepEqual(pairingPreviewOf(pairingLinkOf(code)), expected);
  assert.equal(pairingPreviewOf("cs-pair-v1:not base64"), null);
  assert.equal(pairingPreviewOf("hello"), null);
  assert.equal(pairingPreviewOf(codeOf({ host: "10.0.0.2", port: 1 }))?.hostName, "10.0.0.2");
});
