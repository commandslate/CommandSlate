import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { createConnection } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { isPrivateAddress, makeIdentity } from "./lan.ts";
import { createPhone } from "./phone.ts";
import { type ServeEntry, PhonesStore } from "./phonesStore.ts";
import { TailscaleTrouble } from "./tailscale.ts";

const NAME = "desk.tail1234.ts.net";

function made(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "phone-"));
  const served: ServeEntry[] = [];
  const stand = { trouble: undefined as TailscaleTrouble | undefined, linked: 0, lanHost: null as string | null };
  const identity = makeIdentity();
  const lan = { address: async () => stand.lanHost, identity: () => identity };
  const tailscale = {
    look: async () => {
      if (stand.trouble) throw stand.trouble;
      return { machine: NAME };
    },
    serve: async (target: string, mine: ServeEntry | undefined, keep: (entry: ServeEntry) => void) => {
      if (mine && served.some((s) => s.target === target)) return mine;
      const entry = { httpsPort: 8443, target };
      keep(entry);
      served.push(entry);
      return entry;
    },
    unserve: async (entry: ServeEntry) => {
      if (stand.trouble) throw stand.trouble;
      served.splice(served.findIndex((s) => s.target === entry.target), 1);
    },
  };
  const link = () => {
    stand.linked++;
    return () => void stand.linked--;
  };
  const phone = createPhone({ dataDir, pageDir: dataDir, link, changed: () => {}, log: () => {}, tailscale, lan });
  t.after(async () => {
    stand.trouble = undefined;
    await phone.do({ do: "turnOff" });
    await phone.do({ do: "lanOff" });
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { phone, stand, served, dataDir, identity };
}

/** One private address this computer has, if it is on a private network at all. */
const privateAddress = (): string | undefined =>
  Object.values(networkInterfaces())
    .flat()
    .find((at) => at && !at.internal && isPrivateAddress(at.address))?.address;

/** The status [entry]'s server gives a request that names the tailnet address; null when nothing listens. */
const asked = (entry: ServeEntry) =>
  new Promise<number | null>((done) => {
    request(entry.target, { headers: { Host: `${NAME}:8443` }, setHost: false, agent: false }, (r) => {
      r.resume();
      done(r.statusCode!);
    })
      .on("error", () => done(null))
      .end();
  });

test("it is off, serving and connected to nothing, until it is turned on, and again once turned off", async (t) => {
  const { phone, stand, served } = made(t);
  phone.start();
  assert.deepEqual(await phone.do({ do: "look" }), { on: false, state: "off", machine: NAME, lan: { on: false, state: "off" }, phones: [] });
  assert.equal((await phone.do({ do: "openPairing" })).pairing, undefined, "no code while off");
  assert.deepEqual([served.length, stand.linked], [0, 0]);

  const on = await phone.do({ do: "turnOn" });
  assert.deepEqual([on.state, on.address, stand.linked], ["ready", `https://${NAME}:8443/`, 1]);
  const [entry] = served;
  assert.match(entry!.target, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(await asked(entry!), 404, "there, with no page built");
  const { pairing } = await phone.do({ do: "openPairing" });
  assert.match(pairing!.link!, new RegExp(`^https://${NAME}:8443/#pair=[0-9a-f]{64}$`));

  const off = await phone.do({ do: "turnOff" });
  assert.deepEqual([off.on, off.state, off.pairing, off.address], [false, "off", undefined, undefined]);
  assert.deepEqual([served.length, stand.linked], [0, 0]);
  assert.equal(await asked(entry!), null);
});

test("with Funnel on, or Tailscale signed out, nobody is answered until it is put right", async (t) => {
  const { phone, stand, served } = made(t);
  await phone.do({ do: "turnOn" });
  for (const state of ["funnel", "signedOut"] as const) {
    stand.trouble = new TailscaleTrouble(state);
    const stuck = await phone.do({ do: "look" });
    assert.deepEqual([stuck.on, stuck.state, stuck.address], [true, state, undefined]);
    assert.equal(await asked(served[0]!), 421);
  }
  stand.trouble = undefined;
  assert.equal((await phone.do({ do: "look" })).state, "ready");
  assert.equal(await asked(served[0]!), 404);
});

test("an entry that could not be taken away is said, and tried again at the next start", async (t) => {
  const { phone, stand, served, dataDir } = made(t);
  await phone.do({ do: "turnOn" });
  stand.trouble = new TailscaleTrouble("denied", "Access denied");
  const off = await phone.do({ do: "turnOff" });
  assert.deepEqual([off.on, off.state, off.detail], [false, "off", "Access denied"]);
  assert.ok(new PhonesStore(dataDir).serve, "still remembered");
  stand.trouble = undefined;
  phone.start();
  await phone.do({ do: "look" });
  assert.equal(served.length, 0);
  assert.equal(new PhonesStore(dataDir).serve, undefined);
});

test("the local network is off until turned on, and listens nowhere while this computer has no private address", async (t) => {
  const { phone, stand, dataDir } = made(t);
  phone.start();
  assert.deepEqual((await phone.do({ do: "status" })).lan, { on: false, state: "off" });
  assert.equal(new PhonesStore(dataDir).lan, false);

  const none = await phone.do({ do: "lanOn" });
  assert.deepEqual([none.lan, stand.linked], [{ on: true, state: "noNetwork" }, 0]);
  assert.equal((await phone.do({ do: "openPairing" })).pairing, undefined, "no code with no way in");

  const off = await phone.do({ do: "lanOff" });
  assert.deepEqual([off.lan, new PhonesStore(dataDir).lan], [{ on: false, state: "off" }, false]);
});

test("on the local network its link carries the certificate's pin, and turning it off closes the port", async (t) => {
  const host = privateAddress();
  if (!host) return t.skip("this computer is on no private network");
  const { phone, stand, identity, dataDir } = made(t);
  stand.lanHost = host;
  const on = await phone.do({ do: "lanOn" });
  assert.deepEqual([on.on, on.state, on.lan.state, stand.linked], [false, "off", "ready", 1]);
  const port = new PhonesStore(dataDir).lanPort;
  assert.equal(on.lan.address, `https://${host}:${port}/`);
  const { pairing } = await phone.do({ do: "openPairing" });
  assert.equal(pairing!.link, undefined, "no Tailscale address was made");
  assert.match(pairing!.lanLink!, new RegExp(`^https://${host.replaceAll(".", "\\.")}:${port}/#pair=[0-9a-f]{64}&pin=${identity.pin}$`));

  // Tailscale going on and off again leaves the local network as it was.
  await phone.do({ do: "turnOn" });
  const kept = await phone.do({ do: "turnOff" });
  assert.deepEqual([kept.lan.state, kept.lan.address, stand.linked], ["ready", on.lan.address, 1]);

  // The address went: nothing listens until there is one again.
  stand.lanHost = null;
  phone.start();
  await phone.do({ do: "look" });
  const off = await phone.do({ do: "lanOff" });
  assert.deepEqual([off.lan, stand.linked], [{ on: false, state: "off" }, 0]);
  const again = await new Promise<boolean>((done) => {
    const probe = createConnection({ host, port }, () => (probe.destroy(), done(true))).on("error", () => done(false));
  });
  assert.equal(again, false, "the port is closed");
});