import assert from "node:assert/strict";
import { test } from "node:test";

import type { ServeEntry } from "./phonesStore.ts";
import { Tailscale, TailscaleTrouble, type Ran } from "./tailscale.ts";

const NAME = "desk.tail1234.ts.net";
const TARGET = "http://127.0.0.1:4100";
type Config = { TCP?: Record<string, unknown>; Web?: Record<string, { Handlers: Record<string, { Proxy?: string }> }>; AllowFunnel?: Record<string, boolean>; Foreground?: Record<string, Config> };

/** Tailscale's command as far as phone access uses it, over a Serve config of its own. */
function standIn(over: { status?: object; config?: Config; serve?: Ran } = {}) {
  const config: Config = over.config ?? {};
  const calls: string[][] = [];
  const run = async (args: string[]): Promise<Ran> => {
    calls.push(args);
    const said = (value: unknown) => ({ ok: true, out: JSON.stringify(value) });
    if (args[0] === "status") return said({ BackendState: "Running", Self: { DNSName: `${NAME}.` }, CertDomains: [NAME], ...over.status });
    if (args[1] === "status") return said(config);
    const port = args.find((a) => a.startsWith("--https="))!.slice(8);
    if (args.at(-1) === "off") {
      delete config.Web?.[`${NAME}:${port}`]?.Handlers["/"];
      return { ok: true, out: "" };
    }
    if (over.serve) return over.serve;
    (config.TCP ??= {})[port] = { HTTPS: true };
    const web = ((config.Web ??= {})[`${NAME}:${port}`] ??= { Handlers: {} });
    web.Handlers["/"] = { Proxy: args.at(-1)! };
    return { ok: true, out: "" };
  };
  return { tailscale: new Tailscale(run), calls, config };
}
const web = (port: number, proxy: string, path = "/"): Config => ({ TCP: { [port]: { HTTPS: true } }, Web: { [`${NAME}:${port}`]: { Handlers: { [path]: { Proxy: proxy } } } } });
const state = async (work: Promise<unknown>) => {
  const error = await work.then(
    () => null,
    (e: unknown) => e,
  );
  assert.ok(error instanceof TailscaleTrouble, String(error));
  return error.state;
};

test("what stands in the way is told apart", async () => {
  assert.deepEqual(await standIn().tailscale.look(), { machine: NAME });
  for (const [backend, expected] of [["NeedsLogin", "signedOut"], ["NoState", "signedOut"], ["Stopped", "stopped"], ["NeedsMachineAuth", "needsApproval"]] as const)
    assert.equal(await state(standIn({ status: { BackendState: backend } }).tailscale.look()), expected);
  const noCerts = await standIn({ status: { CertDomains: null } }).tailscale.look();
  assert.deepEqual([noCerts.machine, noCerts.trouble?.state], [NAME, "noHttps"]);
  const failing = (out: string) => new Tailscale(async () => ({ ok: false, out })).look();
  assert.equal(await state(failing("failed to connect to local tailscaled; it doesn't appear to be running")), "notRunning");
  assert.equal(await state(failing("Access denied: serve config denied\nUse 'sudo tailscale serve'")), "denied");
});

test("Serve switched off for the tailnet gives the page that turns it on", async () => {
  const url = "https://login.tailscale.com/f/serve?node=abc";
  const { tailscale } = standIn({ serve: { ok: false, out: `Serve is not enabled on your tailnet.\nTo enable, visit:\n\n\t${url}\n` } });
  const error = await tailscale.serve(TARGET, undefined, () => {}).catch((e: TailscaleTrouble) => e);
  assert.ok(error instanceof TailscaleTrouble);
  assert.deepEqual([error.state, error.fixUrl], ["noHttps", url]);
});

test("it serves the loopback address, tells the entry before making it, and never asks for Funnel", async () => {
  const { tailscale, calls } = standIn();
  const kept: ServeEntry[] = [];
  const entry = await tailscale.serve(TARGET, undefined, (e) => {
    assert.ok(!calls.some((c) => c.includes("--bg")), "kept first");
    kept.push(e);
  });
  assert.deepEqual(entry, { httpsPort: 443, target: TARGET });
  assert.deepEqual(kept, [entry]);
  const before = calls.length;
  await tailscale.serve(TARGET, entry, () => assert.fail("already there"));
  assert.ok(calls.slice(before).every((c) => c[1] === "status"), "nothing is changed twice");
  assert.ok(calls.every((c) => c[0] !== "funnel"));
});

test("a port that serves anything else, or that Funnel publishes, is passed over", async () => {
  for (const config of [web(443, "http://127.0.0.1:3000"), web(443, "http://127.0.0.1:3000", "/app"), { AllowFunnel: { [`${NAME}:443`]: true } }, { Foreground: { x: web(443, "http://127.0.0.1:9") } }]) {
    const { tailscale } = standIn({ config });
    assert.equal((await tailscale.serve(TARGET, undefined, () => {})).httpsPort, 8443);
  }
  const all = [443, 8443, 10443, 4443].map((p) => web(p, "http://127.0.0.1:3000"));
  const full = { Web: Object.assign({}, ...all.map((c) => c.Web)) };
  assert.equal(await state(standIn({ config: full }).tailscale.serve(TARGET, undefined, () => {})), "portsTaken");
});

test("Funnel turned on for its own port stops it", async () => {
  const { tailscale, config } = standIn();
  const entry = await tailscale.serve(TARGET, undefined, () => {});
  config.AllowFunnel = { [`${NAME}:443`]: true };
  assert.equal(await state(tailscale.serve(TARGET, entry, () => {})), "funnel");
});

test("turning off removes this app's entry and no other", async () => {
  const { tailscale, calls, config } = standIn();
  const entry = await tailscale.serve(TARGET, undefined, () => {});
  config.Web![`${NAME}:8443`] = { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } };
  await tailscale.unserve(entry);
  assert.deepEqual(calls.at(-1), ["serve", "--yes", "--https=443", "--set-path=/", "off"]);
  assert.ok(config.Web![`${NAME}:8443`]!.Handlers["/"], "another's stands");

  // The operator has since pointed the port at something of their own.
  config.Web![`${NAME}:443`]!.Handlers["/"] = { Proxy: "http://127.0.0.1:3000" };
  await tailscale.unserve(entry);
  assert.equal(calls.at(-1)![1], "status", "left alone");
});
