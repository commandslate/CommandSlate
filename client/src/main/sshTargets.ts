// Adding a target over SSH: the operator names a computer they can already
// `ssh` into, and CommandSlate does there what Settings > Environments (or
// `slatectl share`) would: finds CommandSlate, keeps its engine running if
// asked, turns sharing on and opens pairing. The one-time code `share pair`
// prints comes back over that same SSH session and is redeemed through
// `ssh -W`, so the target needs no port open beyond SSH and nobody has to
// sit at it. Signing in over SSH as that account is the trust: whoever can
// do that can already run `slatectl share` there.
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";

import { parsePairingCode, sshFailureReason, sshOptions, type SshRoute, validSshDestination } from "../engine/transport.ts";
import type { SshTargetRequest, SshTargetStep } from "../shared/bridge.ts";

/** How long the setup script may take: installing the service and waiting for the engine to come up is the slow part. */
const SETUP_TIMEOUT_MS = 90_000;
/** How long `share pair` has to print its code. */
const CODE_TIMEOUT_MS = 20_000;

/** A shell word that stays one word whatever it holds. */
const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/**
 * Where CommandSlate's engine may be on the target, the operator's own
 * `slatectl` first: on the PATH a non-interactive shell has, the folders the
 * app links it into, the launcher in the app's data folder, then the engine
 * inside an installed app (the .deb's /opt, a Mac's /Applications).
 */
const FIND_ENGINE = `E=""
for c in "$(command -v slatectl 2>/dev/null)" "$HOME/.local/bin/slatectl" "$HOME/bin/slatectl" /usr/local/bin/slatectl /opt/homebrew/bin/slatectl \\
  "\${XDG_DATA_HOME:-$HOME/.local/share}/commandslate/cli-bin/slatectl" "$HOME/Library/Application Support/commandslate/cli-bin/slatectl" \\
  /opt/*/resources/cs-engine /Applications/*.app/Contents/Resources/cs-engine; do
  if [ -n "$c" ] && [ -f "$c" ] && [ -x "$c" ]; then E="$c"; break; fi
done`;

/** Each line the script says for the app starts CS_, the rest is what the engine printed. */
export function setupScript(keepRunning: boolean): string {
  return `${FIND_ENGINE}
if [ -z "$E" ]; then echo "CS_FAIL=missing"; exit 0; fi
echo "CS_ENGINE=$E"
echo "CS_STEP=starting"
if ! "$E" share >/dev/null 2>&1; then
  if [ ${keepRunning ? 1 : 0} = 1 ]; then
    said=$("$E" share install 2>&1)
    i=0
    while [ $i -lt 15 ]; do
      if "$E" share >/dev/null 2>&1; then break; fi
      sleep 1
      i=$((i + 1))
    done
    if ! "$E" share >/dev/null 2>&1; then echo "CS_FAIL=notRunning"; printf '%s\\n' "$said" | sed 's/^/CS_SAID=/'; exit 0; fi
  else
    echo "CS_FAIL=notRunningKeepOff"; exit 0
  fi
fi
echo "CS_STEP=sharing"
if ! said=$("$E" share on 2>&1); then echo "CS_FAIL=share"; printf '%s\\n' "$said" | sed 's/^/CS_SAID=/'; exit 0; fi
printf '%s\\n' "$said" | sed 's/^/CS_STATUS=/'
echo "CS_DONE"
`;
}

/** The script that opens pairing and prints its one-time link; nothing it is asked is answered yes. */
export function pairScript(engine: string): string {
  return `exec ${quoted(engine)} share pair </dev/null\n`;
}

export type SetupOutcome =
  | { ok: true; engine: string; fingerprint: string | null; port: number }
  | { ok: false; reason: "missing" | "notRunning" | "notRunningKeepOff" | "share"; said: string };

/** Reads the setup script's output into what came of it; null when it never got to say. */
export function readSetup(stdout: string): SetupOutcome | null {
  const lines = stdout.split("\n");
  const value = (key: string) => lines.find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1);
  const said = lines.filter((l) => l.startsWith("CS_SAID=")).map((l) => l.slice(8)).join("\n").trim();
  const fail = value("CS_FAIL");
  if (fail === "missing" || fail === "notRunning" || fail === "notRunningKeepOff" || fail === "share") return { ok: false, reason: fail, said };
  const engine = value("CS_ENGINE");
  if (!engine || !lines.includes("CS_DONE")) return null;
  const cert = lines.map((l) => /^CS_STATUS=certificate:\s*([0-9A-Fa-f:]+)/.exec(l)?.[1]).find(Boolean);
  const port = Number(lines.map((l) => /^CS_STATUS=sharing: on, .* port (\d+)\s*$/.exec(l)?.[1]).find(Boolean) ?? 0);
  return { ok: true, engine, fingerprint: cert ? cert.replaceAll(":", "").toLowerCase() : null, port };
}

/** The one-time code in what `share pair` printed so far, if it has printed it. */
export function pairingCodeIn(stdout: string): string | null {
  return /code=(cs-pair-v1:[A-Za-z0-9_-]+)/.exec(stdout)?.[1] ?? null;
}

type Ran = { code: number | null; stdout: string; stderr: string };

/**
 * Runs [script] with `sh -s` on [destination]: the script goes in on stdin,
 * so the target's own login shell, whatever it is, only has to start `sh`.
 * [onLine] hears each line of output as it comes; [until] ends the session
 * early once the output holds what was wanted.
 */
function runRemote(
  destination: string,
  sshPort: number | undefined,
  script: string,
  timeoutMs: number,
  onLine?: (line: string) => void,
  until?: (stdout: string) => boolean,
): Promise<Ran> {
  return new Promise((resolve) => {
    const proc = spawn("ssh", [...sshOptions(sshPort), "--", destination, "sh", "-s"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    let pending = "";
    let settled = false;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };
    const timer = setTimeout(() => {
      proc.kill();
      finish(null);
    }, timeoutMs);
    proc.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stdout += text;
      pending += text;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) onLine?.(line);
      if (until?.(stdout)) {
        finish(0);
        // Left to end by itself: `share pair` exits once the code is used.
        setTimeout(() => proc.kill(), 30_000).unref();
      }
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 8192) stderr += chunk.toString("utf8");
    });
    proc.once("error", (err) => {
      stderr += `could not run ssh: ${err.message}`;
      finish(null);
    });
    proc.once("exit", (code) => finish(code));
    proc.stdin.end(script);
  });
}

export type SshTargetResult = { ok: true; code: string | null; route: SshRoute; fingerprint: string | null } | { ok: false; reason: string };

/** Words for a setup that stopped, saying what to do on [destination]. */
function setupFailure(destination: string, outcome: Extract<SetupOutcome, { ok: false }>): string {
  const said = outcome.said ? ` It said: ${outcome.said}` : "";
  switch (outcome.reason) {
    case "missing":
      return `CommandSlate is not installed on ${destination}. Install it there (the .deb or AppImage on Linux, the app on a Mac) and open it once, then try again.`;
    case "notRunningKeepOff":
      return `CommandSlate is not running on ${destination}. Open it there, or turn on Keep CommandSlate running on the target.`;
    case "notRunning":
      return `CommandSlate could not be started on ${destination}.${said}`;
    case "share":
      return `Sharing could not be turned on on ${destination}.${said}`;
  }
}

/**
 * Sets [request]'s target up for pairing over SSH and gets its one-time
 * code, reporting each step to [onStep]. With [pinnedCerts], a target whose
 * certificate is already paired here gets no new pairing: the answer has
 * no code, only the route to add to it.
 */
export async function prepareSshTarget(request: SshTargetRequest, pinnedCerts: ReadonlySet<string>, onStep: (step: SshTargetStep) => void): Promise<SshTargetResult> {
  const destination = request.destination.trim();
  if (!validSshDestination(destination)) return { ok: false, reason: "That is not an SSH destination. Use user@host, a host name, or a Host from ~/.ssh/config." };
  const sshPort = request.sshPort && Number.isInteger(request.sshPort) && request.sshPort > 0 && request.sshPort < 65536 ? request.sshPort : undefined;
  onStep("connecting");
  const setup = await runRemote(destination, sshPort, setupScript(request.keepRunning), SETUP_TIMEOUT_MS, (line) => {
    if (line === "CS_STEP=starting") onStep("starting");
    if (line === "CS_STEP=sharing") onStep("sharing");
  });
  const outcome = readSetup(setup.stdout);
  if (!outcome) {
    return { ok: false, reason: setup.code === null && !setup.stderr ? `${destination} took too long to answer over SSH.` : sshFailureReason(destination, setup.stderr) };
  }
  if (!outcome.ok) return { ok: false, reason: setupFailure(destination, outcome) };
  onStep("pairing");
  if (outcome.fingerprint && outcome.port && pinnedCerts.has(outcome.fingerprint)) {
    // Paired already (on the network, say): it only needs this road to it as well.
    return { ok: true, code: null, route: { kind: "ssh", destination, ...(sshPort ? { sshPort } : {}), port: outcome.port }, fingerprint: outcome.fingerprint };
  }
  const paired = await runRemote(destination, sshPort, pairScript(outcome.engine), CODE_TIMEOUT_MS, undefined, (out) => pairingCodeIn(out) !== null);
  const code = pairingCodeIn(paired.stdout);
  if (!code) {
    const said = paired.stdout.trim().split("\n").at(-1);
    return { ok: false, reason: said ? `${destination} did not open pairing: ${said}` : sshFailureReason(destination, paired.stderr) };
  }
  const parsed = parsePairingCode(code);
  if (!parsed) return { ok: false, reason: `${destination} printed a pairing code this CommandSlate cannot read. Update CommandSlate on one of them.` };
  return { ok: true, code, route: { kind: "ssh", destination, ...(sshPort ? { sshPort } : {}), port: parsed.port }, fingerprint: parsed.fingerprint };
}

/**
 * The hosts named in ~/.ssh/config (and the files it includes), to offer
 * as destinations. Patterns (`*`, `?`, `!`) are not hosts and are left out.
 */
export function sshConfigHosts(home: string = homedir()): string[] {
  const sshDir = join(home, ".ssh");
  const seen = new Set<string>();
  const hosts: string[] = [];
  const read = (file: string, depth: number) => {
    if (depth > 4 || seen.has(file)) return;
    seen.add(file);
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      return;
    }
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      const m = /^([A-Za-z]+)(?:\s*=\s*|\s+)(.*)$/.exec(line);
      if (!m || line.startsWith("#")) continue;
      const key = m[1]!.toLowerCase();
      const words = m[2]!.split(/\s+/).filter(Boolean);
      if (key === "host") {
        for (const w of words) if (!/[*?!]/.test(w) && validSshDestination(w) && !hosts.includes(w)) hosts.push(w);
      } else if (key === "include") {
        for (const w of words) for (const f of expandInclude(w.replace(/^~(?=\/|$)/, home), sshDir)) read(f, depth + 1);
      }
    }
  };
  read(join(sshDir, "config"), 0);
  return hosts;
}

/** An `Include` path as files: relative to ~/.ssh, with a `*` in its last part matched in that folder. */
function expandInclude(pattern: string, sshDir: string): string[] {
  const full = isAbsolute(pattern) ? pattern : join(sshDir, pattern);
  const name = basename(full);
  if (!/[*?]/.test(name)) return [full];
  const re = new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".")}$`);
  try {
    return readdirSync(dirname(full))
      .filter((f) => re.test(f))
      .sort()
      .map((f) => join(dirname(full), f));
  } catch {
    return [];
  }
}
