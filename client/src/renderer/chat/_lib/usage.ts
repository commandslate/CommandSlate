// One turn's usage, read from the CLI's own map in every spelling a backend
// uses (snake_case from Claude Code and Codex, camelCase from the ACP of Grok and Google Antigravity).
// A missing figure was not
// reported; it is never a zero.
import { l10n } from "../../l10n.ts";

type TurnUsage = {
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  reasoning?: number;
  total?: number;
  costUsd?: number;
  costIsPartial: boolean;
  incomplete: boolean;
  contextTokens?: number;
  contextWindow?: number;
};

function num(map: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const v = map[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v);
  }
  return undefined;
}

function int(map: Record<string, unknown>, keys: string[]): number | undefined {
  const v = num(map, keys);
  return v === undefined ? undefined : Math.round(v);
}

export function readUsage(map: Record<string, unknown> | undefined): TurnUsage | undefined {
  if (!map) return undefined;
  const usage: TurnUsage = {
    input: int(map, ["input_tokens", "prompt_tokens", "inputTokens"]),
    cacheRead: int(map, ["cache_read_input_tokens", "cached_input_tokens", "cacheReadInputTokens", "cachedReadTokens", "cacheReadTokens"]),
    cacheWrite: int(map, ["cache_creation_input_tokens", "cache_write_input_tokens", "cacheCreationInputTokens", "cacheWriteInputTokens", "cacheCreationTokens", "cachedWriteTokens"]),
    output: int(map, ["output_tokens", "completion_tokens", "outputTokens"]),
    reasoning: int(map, ["reasoning_tokens", "reasoning_output_tokens", "reasoningTokens", "thoughtTokens"]),
    total: int(map, ["total_tokens", "totalTokens"]),
    costUsd: num(map, ["total_cost_usd"]),
    costIsPartial: map.cost_is_partial === true,
    incomplete: map.usage_is_incomplete === true,
    contextTokens: int(map, ["context_tokens", "contextTokens"]),
    contextWindow: int(map, ["context_window", "contextWindow"]),
  };
  const empty = [usage.input, usage.cacheRead, usage.cacheWrite, usage.output, usage.reasoning, usage.total, usage.costUsd, usage.contextTokens].every((v) => v === undefined);
  return empty ? undefined : usage;
}

/** The reported total, else the sum of the reported parts. */
export function totalTokens(u: TurnUsage): number | undefined {
  if (u.total !== undefined) return u.total;
  const parts = [u.input, u.cacheRead, u.cacheWrite, u.output].filter((v): v is number => v !== undefined);
  return parts.length ? parts.reduce((a, b) => a + b, 0) : undefined;
}

/** How full the model's context is, 0 to 1. */
export function contextFraction(u: TurnUsage): number | undefined {
  if (u.contextTokens === undefined || !u.contextWindow) return undefined;
  return Math.min(1, Math.max(0, u.contextTokens / u.contextWindow));
}

const usd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" });
const count = new Intl.NumberFormat();

/** A dollar figure; a fraction of a cent reads as "<$0.01", not "$0.00". */
function dollars(value: number): string {
  return value > 0 && value < 0.01 ? l10n.usageUnderCost(usd.format(0.01)) : usd.format(value);
}

/** The footer's "last turn" figure: its cost, or its tokens when no cost was reported. */
export function lastTurnLabel(u: TurnUsage): string | undefined {
  if (u.costUsd !== undefined) return u.costIsPartial ? l10n.usageLastTurnCostAtLeast(dollars(u.costUsd)) : l10n.usageLastTurnCost(dollars(u.costUsd));
  const total = totalTokens(u);
  return total === undefined ? undefined : l10n.usageLastTurnTokens(count.format(total));
}

/** Every reported figure, one line each, for the footer's tooltip. */
export function detailLines(u: TurnUsage): string[] {
  const lines: string[] = [];
  if (u.input !== undefined) lines.push(l10n.usageInput(count.format(u.input)));
  if (u.cacheRead !== undefined) lines.push(l10n.usageCacheRead(count.format(u.cacheRead)));
  if (u.cacheWrite !== undefined) lines.push(l10n.usageCacheWrite(count.format(u.cacheWrite)));
  if (u.output !== undefined) lines.push(l10n.usageOutput(count.format(u.output)));
  if (u.reasoning !== undefined) lines.push(l10n.usageReasoning(count.format(u.reasoning)));
  if (u.total !== undefined) lines.push(l10n.usageTotal(count.format(u.total)));
  if (contextFraction(u) !== undefined) lines.push(l10n.usageContextOf(count.format(u.contextTokens!), count.format(u.contextWindow!)));
  if (u.incomplete) lines.push(l10n.usageIncomplete);
  return lines;
}
