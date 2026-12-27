// The operator's own Tailscale, driven through its command: whether it can
// carry phone access, and the one Serve entry phone access makes.
//
// Only `status`, `serve status`, and `serve ... --https=<port> --set-path=/`
// to add or take away that entry are ever run. Never `funnel`, `up`, `reset`
// or a sign-in: those are the operator's.
import { execFile, spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { delimiter, join } from "node:path";

import type { PhoneState } from "../../shared/phone.ts";
import type { ServeEntry } from "./phonesStore.ts";

/** The HTTPS ports phone access tries, in order: the plain address first. */
const PORTS = [443, 8443, 10443, 4443] as const;
const ASK_MS = 10_000;
/** Serve waits for the operator to allow it in the admin console; the address it prints by then is what matters. */
const SERVE_MS = 20_000;

export type Ran = { ok: boolean; out: string };
export type Run = (args: string[], timeoutMs: number) => Promise<Ran>;

/** Something that stands in the way, as `PhoneStatus` says it. */
export class TailscaleTrouble extends Error {
  readonly state: PhoneState;
  readonly fixUrl?: string;
  constructor(state: PhoneState, detail = "", fixUrl?: string) {
    super(detail);
    this.state = state;
    this.fixUrl = fixUrl;
  }
}

/** Where the `tailscale` command is: on PATH, else where each OS's installer puts it (an app opened from the Dock has a short PATH). */
export function findTailscale(env: NodeJS.ProcessEnv = process.env): string | null {
  const exe = process.platform === "win32" ? "tailscale.exe" : "tailscale";
  const known =
    process.platform === "win32"
      ? [join(env.ProgramFiles ?? "C:\\Program Files", "Tailscale", exe)]
      : ["/usr/bin/tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"];
  const onPath = (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, exe));
  return [...onPath, ...known].find((path) => statSync(path, { throwIfNoEntry: false })?.isFile()) ?? null;
}

// The Mac app's binary is its CLI only when told so.
const cliEnv = () => ({ ...process.env, TAILSCALE_BE_CLI: "1" });

const runTailscale: Run = (args, timeoutMs) => {
  const command = findTailscale();
  if (!command) return Promise.reject(new TailscaleTrouble("missing"));
  return new Promise((done) => {
    execFile(command, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: cliEnv() }, (error, stdout, stderr) => done({ ok: !error, out: error ? `${stdout}\n${stderr}`.trim() : stdout }));
  });
};

type ServeConfig = {
  TCP?: Record<string, unknown> | null;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> | null }> | null;
  AllowFunnel?: Record<string, boolean> | null;
  Foreground?: Record<string, ServeConfig> | null;
};

/** The words of a failed run as something the operator can act on. */
function troubleOf(out: string): TailscaleTrouble {
  if (/access denied|permission denied|--operator|must be root/i.test(out)) return new TailscaleTrouble("denied", out);
  if (/failed to connect|not running|is tailscaled running/i.test(out)) return new TailscaleTrouble("notRunning", out);
  const url = /https:\/\/login\.tailscale\.com\/\S+/.exec(out)?.[0];
  if (url || /not enabled|HTTPS (?:cert|is)/i.test(out)) return new TailscaleTrouble("noHttps", out, url);
  return new TailscaleTrouble("failed", out);
}

function parsed<T>(out: string): T {
  try {
    return JSON.parse(out) as T;
  } catch {
    throw new TailscaleTrouble("failed", out.slice(0, 500));
  }
}

const portOf = (hostPort: string) => Number(hostPort.slice(hostPort.lastIndexOf(":") + 1));

/** Whether anything is served or published on [port], by any run of Serve or Funnel. */
function taken(config: ServeConfig, port: number): boolean {
  return (
    Object.keys(config.TCP ?? {}).some((p) => Number(p) === port) ||
    Object.keys(config.Web ?? {}).some((h) => portOf(h) === port) ||
    published(config, port) ||
    Object.values(config.Foreground ?? {}).some((c) => taken(c, port))
  );
}

/** Whether Funnel lets the internet at [port]. */
const published = (config: ServeConfig, port: number): boolean => Object.entries(config.AllowFunnel ?? {}).some(([h, on]) => on && portOf(h) === port);

/** Whether [entry] is in [config] as this app made it: its port's root goes to its target. */
export const holds = (config: ServeConfig, entry: ServeEntry): boolean =>
  Object.entries(config.Web ?? {}).some(([h, web]) => portOf(h) === entry.httpsPort && web.Handlers?.["/"]?.Proxy === entry.target);

const offArgs = (entry: ServeEntry) => ["serve", "--yes", `--https=${entry.httpsPort}`, "--set-path=/", "off"];

export class Tailscale {
  private readonly run: Run;
  constructor(run: Run = runTailscale) {
    this.run = run;
  }

  private async ask<T>(args: string[]): Promise<T> {
    const { ok, out } = await this.run(args, ASK_MS);
    if (!ok) throw troubleOf(out);
    return parsed<T>(out);
  }

  /** This computer's tailnet name, lower case; throws what stands in the way of serving on it, with the name when it has one. */
  async look(): Promise<{ machine: string; trouble?: TailscaleTrouble }> {
    const status = await this.ask<{ BackendState?: string; Self?: { DNSName?: string } | null; CertDomains?: string[] | null }>(["status", "--json", "--peers=false"]);
    switch (status.BackendState) {
      case "Running":
        break;
      case "Stopped":
        throw new TailscaleTrouble("stopped");
      case "NeedsMachineAuth":
        throw new TailscaleTrouble("needsApproval");
      case "Starting":
        throw new TailscaleTrouble("notRunning");
      default:
        throw new TailscaleTrouble("signedOut");
    }
    const machine = (status.Self?.DNSName ?? "").replace(/\.$/, "").toLowerCase();
    // A tailnet with MagicDNS off names no computer, and has no certificates either.
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(machine)) return { machine: "", trouble: new TailscaleTrouble("noHttps") };
    const certs = (status.CertDomains ?? []).map((d) => d.toLowerCase());
    return certs.includes(machine) ? { machine } : { machine, trouble: new TailscaleTrouble("noHttps") };
  }

  private async config(): Promise<ServeConfig> {
    return (await this.ask<ServeConfig | null>(["serve", "status", "--json"])) ?? {};
  }

  /**
   * Serves [target] on this computer's tailnet name and gives the entry.
   * [mine], the entry kept from before, is reused when it still stands. One
   * that is somebody else's is never written over: another port is used.
   * [keep] is told the entry before it is made, so a crash cannot orphan it.
   */
  async serve(target: string, mine: ServeEntry | undefined, keep: (entry: ServeEntry) => void): Promise<ServeEntry> {
    let config = await this.config();
    if (mine && holds(config, mine)) {
      if (published(config, mine.httpsPort)) throw new TailscaleTrouble("funnel", String(mine.httpsPort));
      if (mine.target === target) return mine;
      await this.unserve(mine);
      config = await this.config();
    }
    const ports = mine ? [mine.httpsPort, ...PORTS.filter((p) => p !== mine.httpsPort)] : PORTS;
    const httpsPort = ports.find((port) => !taken(config, port));
    if (httpsPort === undefined) throw new TailscaleTrouble("portsTaken");
    const entry = { httpsPort, target };
    keep(entry);
    const { ok, out } = await this.run(["serve", "--bg", "--yes", `--https=${httpsPort}`, "--set-path=/", target], SERVE_MS);
    if (!ok) throw troubleOf(out);
    config = await this.config();
    if (!holds(config, entry)) throw new TailscaleTrouble("failed", out);
    if (published(config, httpsPort)) throw new TailscaleTrouble("funnel", String(httpsPort));
    return entry;
  }

  /** Takes [entry] away if it is still as this app made it; anything else on its port is left alone. */
  async unserve(entry: ServeEntry): Promise<void> {
    if (!holds(await this.config(), entry)) return;
    const { ok, out } = await this.run(offArgs(entry), ASK_MS);
    if (!ok) throw troubleOf(out);
  }
}

/**
 * `unserve` before this returns, for the app quitting: with nothing behind
 * it, the entry would hand phones to whatever took the port next. False when
 * it may still be there.
 */
export function unserveNow(entry: ServeEntry): boolean {
  const command = findTailscale();
  if (!command) return false;
  const run = (args: string[]) => spawnSync(command, args, { encoding: "utf8", timeout: 2_000, windowsHide: true, env: cliEnv() });
  const status = run(["serve", "status", "--json"]);
  if (status.status !== 0) return false;
  try {
    if (!holds((JSON.parse(status.stdout) as ServeConfig | null) ?? {}, entry)) return true;
  } catch {
    return false;
  }
  return run(offArgs(entry)).status === 0;
}
