// Starting the engine when the operator signs in, so automations run after a
// restart with the app never opened (Settings > Agents). While the app has
// been open since, nothing here is needed: its engine outlives the window.
//
// Off until switched on, and the switch is what the system itself says: a
// systemd user unit on Linux, a launch agent on macOS, a Run entry in the
// account's registry on Windows (written to the documentation, never run on a
// real Windows). It starts `cs-engine serve`, which leaves at once when an
// engine already runs for the data folder, so it never makes a second one.
// Each data folder has a service of its own, so two channels keep a switch each.
//
// Switching it off or updating the app never stops the engine that runs, with
// the agents in it: only what starts the next one changes. [refreshService]
// writes the entry again on each start of the app, since an update moves the
// engine (an AppImage's copy) and the old one is deleted.
//
// Kept apart from Electron, and from the real systemctl, so it can be tested.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Whether this computer can start the engine at sign-in, and whether it is set to. */
export type BackgroundService = { supported: boolean; on: boolean };

/** What the service starts. */
export interface ServiceSpec {
  readonly dataDir: string;
  readonly executable: string;
  readonly appVersion: string;
}

/** The system it is installed on. */
export interface ServiceHost {
  readonly platform: string;
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
  readonly uid: number;
  readonly run: (program: string, args: string[]) => Promise<{ ok: boolean; out: string }>;
}

export const thisHost = (): ServiceHost => ({
  platform: process.platform,
  env: process.env,
  home: homedir(),
  uid: process.getuid?.() ?? 0,
  run: (program, args) =>
    new Promise((done) => {
      execFile(program, args, { timeout: 10_000, windowsHide: true }, (error, stdout, stderr) => done({ ok: !error, out: `${stdout}${stderr}`.trim() }));
    }),
});

/** This data folder's part of the service's name. */
const mark = (dataDir: string) => createHash("sha256").update(dataDir).digest("hex").slice(0, 8);
export const unitName = (dataDir: string) => `commandslate-background-${mark(dataDir)}.service`;
export const agentLabel = (dataDir: string) => `ai.commandslate.background.${mark(dataDir)}`;
const runEntry = (dataDir: string) => `CommandSlate background ${mark(dataDir)}`;
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

/** The file that is the service; null on Windows, which keeps it in the registry. */
export function serviceFile(dataDir: string, host: ServiceHost): string | null {
  if (host.platform === "linux") return join(host.env.XDG_CONFIG_HOME?.trim() || join(host.home, ".config"), "systemd", "user", unitName(dataDir));
  if (host.platform === "darwin") return join(host.home, "Library", "LaunchAgents", `${agentLabel(dataDir)}.plist`);
  return null;
}

const args = (spec: ServiceSpec) => ["serve", "--data-dir", spec.dataDir, "--app-version", spec.appVersion];

/** One word of a systemd command line. */
const systemdWord = (word: string) => `"${word.replace(/[\\"]/g, (c) => `\\${c}`).replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;

/** The unit: started at sign-in, again only after a failure, and not at all once the app is uninstalled. */
export function systemdUnit(spec: ServiceSpec): string {
  return [
    "[Unit]",
    "Description=CommandSlate automations",
    `ConditionPathExists=${spec.executable.replace(/%/g, "%%")}`,
    "StartLimitIntervalSec=300",
    "StartLimitBurst=5",
    "",
    "[Service]",
    `ExecStart=${[spec.executable, ...args(spec)].map(systemdWord).join(" ")}`,
    "Restart=on-failure",
    "RestartSec=5",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function launchAgent(spec: ServiceSpec): string {
  const words = [spec.executable, ...args(spec)].map((word) => `\t\t<string>${xml(word)}</string>`);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    `\t<key>Label</key>\n\t<string>${agentLabel(spec.dataDir)}</string>`,
    `\t<key>ProgramArguments</key>\n\t<array>\n${words.join("\n")}\n\t</array>`,
    "\t<key>RunAtLoad</key>\n\t<true/>",
    "\t<key>KeepAlive</key>\n\t<dict>\n\t\t<key>SuccessfulExit</key>\n\t\t<false/>\n\t</dict>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

/** One word of a Windows command line, as its programs split one: backslashes double only before a quote. */
const windowsWord = (word: string) => `"${word.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;

/** The Run entry's command; conhost keeps a console program from opening a window. */
export const windowsCommand = (spec: ServiceSpec) => ["conhost.exe", "--headless", ...[spec.executable, ...args(spec)].map(windowsWord)].join(" ");

const fileText = (spec: ServiceSpec, host: ServiceHost) => (host.platform === "darwin" ? launchAgent(spec) : systemdUnit(spec));

/** Whether [spec]'s engine is still there once the app has quit: one inside an AppImage's mount is not. */
const lasting = (spec: ServiceSpec, host: ServiceHost) => !!spec.executable && !(host.env.APPDIR && spec.executable.startsWith(host.env.APPDIR));

/** What the system says of the service now. */
export async function serviceState(spec: ServiceSpec, host: ServiceHost): Promise<BackgroundService> {
  const file = serviceFile(spec.dataDir, host);
  switch (host.platform) {
    case "linux": {
      if (!(await host.run("systemctl", ["--user", "show-environment"])).ok) return { supported: false, on: false };
      const on = existsSync(file!) && (await host.run("systemctl", ["--user", "is-enabled", unitName(spec.dataDir)])).out === "enabled";
      return { supported: on || lasting(spec, host), on };
    }
    case "darwin": {
      if (!existsSync(file!)) return { supported: !!spec.executable, on: false };
      // Login Items in System Settings can turn it off with its file still there.
      const { out } = await host.run("launchctl", ["print-disabled", `gui/${host.uid}`]);
      const off = new RegExp(`"${agentLabel(spec.dataDir).replace(/\./g, "\\.")}" => (true|disabled)`).test(out);
      return { supported: true, on: !off };
    }
    case "win32":
      return { supported: !!spec.executable, on: (await host.run("reg", ["query", RUN_KEY, "/v", runEntry(spec.dataDir)])).ok };
    default:
      return { supported: false, on: false };
  }
}

const register = (spec: ServiceSpec, host: ServiceHost) =>
  host.run("reg", ["add", RUN_KEY, "/v", runEntry(spec.dataDir), "/t", "REG_SZ", "/d", windowsCommand(spec), "/f"]);

/** Turns the service on or off, and answers what the system then says. */
export async function setService(on: boolean, spec: ServiceSpec, host: ServiceHost): Promise<BackgroundService> {
  if (on) await install(spec, host);
  else await remove(spec, host);
  return serviceState(spec, host);
}

async function install(spec: ServiceSpec, host: ServiceHost): Promise<void> {
  if (!lasting(spec, host)) throw new Error("The engine could not be copied out of the AppImage.");
  const file = serviceFile(spec.dataDir, host);
  if (file) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, fileText(spec, host));
  }
  const steps: { ok: boolean; out: string }[] = [];
  if (host.platform === "linux") {
    // Not started: this app's engine runs already, and a start now would leave at once.
    steps.push(await host.run("systemctl", ["--user", "daemon-reload"]), await host.run("systemctl", ["--user", "enable", unitName(spec.dataDir)]));
  } else if (host.platform === "darwin") {
    // launchd reads the file at the next sign-in; this only takes back an earlier "off".
    steps.push(await host.run("launchctl", ["enable", `gui/${host.uid}/${agentLabel(spec.dataDir)}`]));
  } else {
    steps.push(await register(spec, host));
  }
  const failed = steps.find((step) => !step.ok);
  if (!failed) return;
  await remove(spec, host);
  throw new Error(failed.out || "The system refused it.");
}

async function remove(spec: ServiceSpec, host: ServiceHost): Promise<void> {
  const file = serviceFile(spec.dataDir, host);
  if (host.platform === "linux") {
    const unit = unitName(spec.dataDir);
    await host.run("systemctl", ["--user", "disable", unit]);
    rmSync(file!, { force: true });
    await host.run("systemctl", ["--user", "daemon-reload"]);
  } else if (host.platform === "darwin") {
    const job = `gui/${host.uid}/${agentLabel(spec.dataDir)}`;
    rmSync(file!, { force: true });
    // Unloading a job ends its process, with every agent in it: one that runs is left to the sign-out.
    const loaded = await host.run("launchctl", ["print", job]);
    if (loaded.ok && !/^\s*pid = \d+/m.test(loaded.out)) await host.run("launchctl", ["bootout", job]);
  } else {
    await host.run("reg", ["delete", RUN_KEY, "/v", runEntry(spec.dataDir), "/f"]);
  }
}

/** Points an installed service at this app's engine and version; one that is not installed stays so. */
export async function refreshService(spec: ServiceSpec, host: ServiceHost): Promise<void> {
  if (!lasting(spec, host)) return;
  const file = serviceFile(spec.dataDir, host);
  if (!file) {
    if (host.platform === "win32" && (await serviceState(spec, host)).on) await register(spec, host);
    return;
  }
  const text = fileText(spec, host);
  // Read and written before anything is waited for: the engine it names is deleted once this app's runs.
  if (!existsSync(file) || readFileSync(file, "utf8") === text) return;
  writeFileSync(file, text);
  if (host.platform === "linux") await host.run("systemctl", ["--user", "daemon-reload"]);
}
