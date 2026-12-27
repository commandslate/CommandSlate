import assert from "node:assert/strict";
import { createHash, createPrivateKey, X509Certificate } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { assertPrivate, isPrivateAddress, lanIdentity, makeIdentity } from "./lan.ts";

test("only an address a private network routes is one to listen on", () => {
  for (const host of ["10.0.0.4", "172.16.0.1", "172.31.255.254", "192.168.1.20"]) assert.equal(isPrivateAddress(host), true, host);
  for (const host of ["", "0.0.0.0", "127.0.0.1", "::", "::1", "localhost", "8.8.8.8", "172.15.0.1", "172.32.0.1", "192.169.1.1", "169.254.10.1", "100.100.1.1", "fe80::1", "192.168.1.20:443", "192.168.1"])
    assert.equal(isPrivateAddress(host), false, host);
  assert.throws(() => assertPrivate("0.0.0.0"), /one private address only/);
  assert.throws(() => assertPrivate(""), /every address/);
});

test("the certificate is this key's own, and its pin is its SHA-256", () => {
  const made = makeIdentity();
  const cert = new X509Certificate(made.cert);
  assert.ok(cert.checkPrivateKey(createPrivateKey(made.key)));
  assert.ok(cert.verify(cert.publicKey), "signed by itself");
  assert.equal(made.pin, createHash("sha256").update(cert.raw).digest("hex"));
  assert.match(made.pin, /^[0-9a-f]{64}$/);
  assert.ok(new Date(cert.validFrom).getTime() < Date.now() && new Date(cert.validTo).getTime() > Date.now());
  assert.notEqual(makeIdentity().pin, made.pin, "each computer's is its own");
});

test("the identity is kept, so paired phones still know this computer after a restart", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "phone-lan-"));
  try {
    const first = lanIdentity(dataDir);
    assert.deepEqual(lanIdentity(dataDir), first);
    // A key that is not the certificate's own could not prove it: a new pair is made.
    writeFileSync(join(dataDir, "phone", "lan-key.pem"), makeIdentity().key);
    const next = lanIdentity(dataDir);
    assert.notEqual(next.pin, first.pin);
    assert.ok(new X509Certificate(next.cert).checkPrivateKey(createPrivateKey(next.key)));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
