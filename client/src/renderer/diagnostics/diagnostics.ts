// The local failure log behind Settings > Diagnostics: never uploaded, every field
// redacted on the way in, a ring of the newest 500 in memory and each entry
// appended to `<data>/diagnostics/diagnostics.log` by the main process.

export type DiagnosticEntry = {
  time: Date;
  /** Where it happened, short and stable for filtering: `git`, `terminal`, ... */
  area: string;
  message: string;
  error?: string;
  stack?: string;
  context: Record<string, string>;
  /** Identical failures recordThrottled held back before this one. */
  suppressed: number;
};

const CAPACITY = 500;
const DEFAULT_WINDOW_MS = 5 * 60_000;
const STACK_FRAMES = 12;

export const hasDetail = (e: DiagnosticEntry) => e.error !== undefined || e.stack !== undefined || Object.keys(e.context).length > 0;

/** Local ISO 8601 time with milliseconds and no offset, as the shared log's lines carry it. */
function localIso(time: Date): string {
  const pad = (v: number, n = 2) => String(v).padStart(n, "0");
  return `${pad(time.getFullYear(), 4)}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}T${pad(time.getHours())}:${pad(time.getMinutes())}:${pad(time.getSeconds())}.${pad(time.getMilliseconds(), 3)}`;
}

/** The entry as pasteable plain text, already redacted. */
export function entryText(e: DiagnosticEntry, withStack = true): string {
  let out = `${localIso(e.time)}  [${e.area}] ${e.message}`;
  if (e.suppressed > 0) out += `  (+${e.suppressed} similar held back)`;
  if (e.error !== undefined) out += `\n  error: ${e.error.replaceAll("\n", "\n    ")}`;
  for (const [key, value] of Object.entries(e.context)) out += `\n  ${key}: ${value}`;
  if (withStack && e.stack?.trim()) out += `\n  stack:\n    ${e.stack.trimEnd().replaceAll("\n", "\n    ")}`;
  return out;
}

const SECRET_KEY = /(token|secret|password|passwd|apikey|api_key|cookie|authorization)/i;

const SECRET_PATTERNS: [RegExp, string][] = [
  // Credentials in a URL: https://user:token@host
  [/(\b[a-z][a-z0-9+.-]{0,15}:\/\/)[^\s/@:]{1,128}:[^\s/@]{1,512}@/g, "$1<redacted>@"],
  // Authorization headers and bearer tokens.
  [/(authorization\s*[:=]\s*)(\S+\s+)?\S+/gi, "$1<redacted>"],
  [/\bbearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer <redacted>"],
  // key=value and "key": "value" for anything named like a secret.
  [/((?<![A-Za-z])(?:access[_-]?|refresh[_-]?|id[_-]?|private[_-]?|api[_-]?|client[_-]?)?(?:token|key|secret|password|passwd|pwd|cookie)["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, "$1<redacted>"],
  // Vendor token shapes: GitHub, GitLab, Linear, Slack, OpenAI/Anthropic, AWS, Stripe, JWTs.
  [/\b(gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})/g, "<token>"],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, "<token>"],
  [/\blin_(api|oauth)_[A-Za-z0-9]{16,}/g, "<token>"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, "<token>"],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "<token>"],
  [/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, "<token>"],
  [/\b[rs]k_(live|test)_[A-Za-z0-9]{16,}/g, "<token>"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "<token>"],
  // Emails, bounded on both sides so long word runs stay linear.
  [/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24}\b/g, "<email>"],
];

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** [text] without tokens, emails or the home directory. */
export function redact(text: string, home: string | undefined): string {
  let out = text;
  if (home && home.length > 1) {
    // Both separators and any case: Windows and macOS match paths case-insensitively.
    for (const variant of new Set([home, home.replaceAll("\\", "/"), home.replaceAll("/", "\\")])) {
      out = out.replace(new RegExp(`${escapeRegExp(variant)}(?![A-Za-z0-9_.-])`, "gi"), "~");
    }
  }
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    // An unmatched group is empty.
    out = out.replace(pattern, (...m: unknown[]) => replacement.replace(/\$(\d)/g, (_, g: string) => (m[Number(g)] as string | undefined) ?? ""));
  }
  return out;
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return text.length > 4000 ? `${text.slice(0, 4000)}...` : text;
}

function trimStack(stack: string): string {
  const lines = stack.split("\n");
  if (lines.length <= STACK_FRAMES) return stack;
  return [...lines.slice(0, STACK_FRAMES), `... ${lines.length - STACK_FRAMES} more frames`].join("\n");
}

type Details = { error?: unknown; stack?: string; context?: Record<string, unknown> };

class DiagnosticsLog {
  private ring: DiagnosticEntry[] = [];
  private throttles = new Map<string, { last: number; held: number }>();
  private listeners = new Set<() => void>();
  private unseen = 0;
  /** The home directory redaction hides, set once the machine is known. */
  home: string | undefined;
  /** Where each entry's text goes for the file copy; none keeps it in memory only. */
  sink: ((text: string) => void) | undefined;
  /** Where each entry goes in place of this window's own list: a popped window hands its entries to the workspace window. */
  relay: ((entry: DiagnosticEntry) => void) | undefined;

  /** Records a failure. Never throws. */
  record(area: string, message: string, details: Details = {}, suppressed = 0): void {
    try {
      const context: Record<string, string> = {};
      for (const [key, value] of Object.entries(details.context ?? {})) {
        if (value === null || value === undefined) continue;
        context[key] = SECRET_KEY.test(key) ? "<redacted>" : redact(String(value), this.home);
      }
      const stack = details.stack ?? (details.error instanceof Error ? details.error.stack : undefined);
      const entry: DiagnosticEntry = {
        time: new Date(),
        area,
        message: redact(message, this.home),
        error: details.error === undefined ? undefined : redact(errorText(details.error), this.home),
        stack: stack === undefined ? undefined : redact(trimStack(stack), this.home),
        context,
        suppressed,
      };
      if (this.relay) return this.relay(entry);
      this.ring = [entry, ...this.ring].slice(0, CAPACITY);
      this.unseen++;
      this.sink?.(entryText(entry));
      this.notify();
    } catch {
      // The logger must never throw into the path that is reporting a failure.
    }
  }

  /** Records at most once per window per area and key, carrying the count held back. For loops that fail every tick. */
  recordThrottled(area: string, message: string, details: Details & { key?: string; windowMs?: number } = {}): void {
    const id = `${area}\u0000${details.key ?? message}`;
    const now = Date.now();
    const throttle = this.throttles.get(id);
    if (throttle && now - throttle.last < (details.windowMs ?? DEFAULT_WINDOW_MS)) {
      throttle.held++;
      return;
    }
    this.throttles.set(id, { last: now, held: 0 });
    if (this.throttles.size > 256) {
      for (const [key, value] of this.throttles) if (now - value.last > 3_600_000) this.throttles.delete(key);
    }
    this.record(area, message, details, throttle?.held ?? 0);
  }

  get entries(): readonly DiagnosticEntry[] {
    return this.ring;
  }

  get areas(): string[] {
    return [...new Set(this.ring.map((e) => e.area))].sort();
  }

  get unseenCount(): number {
    return this.unseen;
  }

  markSeen(): void {
    if (this.unseen === 0) return;
    this.unseen = 0;
    this.notify();
  }

  /** The newest [n] entries as pasteable text, oldest first. */
  copyText(n: number, area: string | null): string {
    return this.ring
      .filter((e) => area === null || e.area === area)
      .slice(0, n)
      .reverse()
      .map((e) => entryText(e))
      .join("\n\n");
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

export const diagnostics = new DiagnosticsLog();
