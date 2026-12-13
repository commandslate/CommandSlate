// How a harness takes a message sent while its reply runs (steering), read
// from its Provider record where the engine says (`steer1`), and from the
// harness's name where an older engine does not. No React and no store, so a
// test can load it.
import type { Provider } from "../../engine/wire.ts";

/**
 * "join": the message lands in the running reply at its next step (Claude
 * Code, Antigravity). "native": the CLI's own steer (Codex). "interrupt": the
 * current step is stopped and the message starts the next one. "none": it
 * waits for the reply to end.
 */
export type SteerMode = "join" | "native" | "interrupt" | "none";

const MODES: readonly string[] = ["join", "native", "interrupt", "none"] satisfies SteerMode[];

/** What an engine without `steer1` steers: Claude Code and Codex, as before it. */
const FALLBACK: Record<string, SteerMode> = { claude: "join", codex: "native" };

/**
 * The Provider fields `steer1` adds, read defensively so this builds against
 * a wire.ts generated before and after them.
 */
type SteerFields = { steer?: unknown; steerReason?: unknown };

/** [providerId]'s mode and, at "none", the engine's reason when it gave one. */
export type Steer = { mode: SteerMode; reason?: string };

/**
 * How [providerId] (its record in [providers], when loaded) takes a message
 * mid-reply on an engine with [capabilities]. Without `steer1`, or without a
 * record that says, Claude Code joins, Codex steers natively and the rest wait.
 */
export function steerMode(providerId: string | undefined, providers: readonly Provider[], capabilities: readonly string[] | undefined): Steer {
  const fallback: Steer = { mode: (providerId && FALLBACK[providerId]) || "none" };
  if (!providerId || !capabilities?.includes("steer1")) return fallback;
  const record = providers.find((p) => p.id === providerId) as (Provider & SteerFields) | undefined;
  const mode = record?.steer;
  if (typeof mode !== "string" || !MODES.includes(mode)) return fallback;
  const reason = typeof record?.steerReason === "string" && record.steerReason.trim() ? record.steerReason.trim() : undefined;
  return mode === "none" && reason ? { mode, reason } : { mode: mode as SteerMode };
}

/** [providers] by how each takes a message mid-reply, by name, in their order: joined (join, native), interrupting, or waiting with the engine's reason. */
export function steerByHarness(providers: readonly Provider[], capabilities: readonly string[] | undefined): { joins: string[]; interrupts: string[]; waits: { name: string; reason?: string }[] } {
  const joins: string[] = [];
  const interrupts: string[] = [];
  const waits: { name: string; reason?: string }[] = [];
  for (const p of providers) {
    const { mode, reason } = steerMode(p.id, providers, capabilities);
    if (mode === "interrupt") interrupts.push(p.name);
    else if (mode === "none") waits.push(reason ? { name: p.name, reason } : { name: p.name });
    else joins.push(p.name);
  }
  return { joins, interrupts, waits };
}

/**
 * The `sendDuringReply` setting: "queue" holds a message for the reply's end;
 * "steer" sends it into the reply where the harness joins it (join, native)
 * and queues it where steering would interrupt; "steerAll" steers there too.
 */
export type DuringReply = "queue" | "steer" | "steerAll";

/** The stored [value] as a `DuringReply`; anything else is the default, queue. */
export const duringReplyOf = (value: unknown): DuringReply => (value === "steer" || value === "steerAll" ? value : "queue");

/**
 * Whether Enter mid-reply steers a harness of [mode] by the setting [value]:
 * an interrupting one only where the operator chose that for it too. At
 * "none" it says what was picked; the send path queues it, and says why.
 */
export function steersFor(value: unknown, mode: SteerMode): boolean {
  const picked = duringReplyOf(value);
  return mode === "interrupt" ? picked === "steerAll" : picked !== "queue";
}
