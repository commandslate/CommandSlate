// What a page said and fetched since it loaded, kept per page and bounded, for
// `browser_read` console and network.

/** The lines and requests kept per page. */
export const CONSOLE_LIMIT = 500;
const NETWORK_LIMIT = 500;

type ConsoleLine = { level: string; message: string };

export class ConsoleBuffer {
  lines: ConsoleLine[] = [];

  add(level: string, message: string): void {
    this.lines.push({ level, message });
    if (this.lines.length > CONSOLE_LIMIT) this.lines.splice(0, this.lines.length - CONSOLE_LIMIT);
  }

  clear(): void {
    this.lines = [];
  }
}

/** A console API call's type as the level `browser_read` names. */
export function consoleLevel(type: string): string {
  switch (type) {
    case "error":
    case "assert":
      return "error";
    case "warning":
      return "warning";
    case "debug":
      return "debug";
    case "info":
      return "info";
    default:
      return "log";
  }
}

type RemoteValue = { type?: string; value?: unknown; description?: string; unserializableValue?: string };

/** A console call's arguments as one line, as a page's own console prints them. */
export function consoleText(args: RemoteValue[]): string {
  return args
    .map((a) => {
      if (a.type === "string") return String(a.value);
      if (a.unserializableValue !== undefined) return a.unserializableValue;
      if (a.value !== undefined) return typeof a.value === "object" ? JSON.stringify(a.value) : String(a.value);
      return a.description ?? a.type ?? "";
    })
    .join(" ");
}

type ConsoleQuery = { errorsOnly: boolean; pattern: string; limit: number };

/** The console action's answer, or an error sentence for a bad pattern. */
export function readConsole(buffer: ConsoleBuffer, q: ConsoleQuery): { message: string; console: string } | { error: string } {
  let matcher: RegExp | null = null;
  if (q.pattern) {
    try {
      matcher = new RegExp(q.pattern, "i");
    } catch {
      return { error: `"${q.pattern}" is not a valid pattern.` };
    }
  }
  let lines = buffer.lines.filter((m) => (!q.errorsOnly || m.level === "error") && (!matcher || matcher.test(m.message)));
  const total = lines.length;
  if (lines.length > q.limit) lines = lines.slice(lines.length - q.limit);
  return {
    message:
      total === 0 ? "Nothing in the console since this page loaded." : `${total} message${total === 1 ? "" : "s"}${total > q.limit ? `, showing the last ${q.limit}` : ""}.`,
    console: lines.map((m) => `[${m.level}] ${m.message.length > 2000 ? `${m.message.slice(0, 2000)}...` : m.message}`).join("\n"),
  };
}

type NetworkEntry = {
  id: string;
  url: string;
  /** "document" for the page itself, else the resource's kind, lower case. */
  kind: string;
  started: number;
  ended?: number;
  status?: number;
  bytes?: number;
  cached?: boolean;
  failed?: boolean;
};

export class NetworkLog {
  private entries = new Map<string, NetworkEntry>();

  get size(): number {
    return this.entries.size;
  }

  start(id: string, url: string, kind: string, at: number): void {
    // A redirect reuses the id: the hop before it is its own row.
    const was = this.entries.get(id);
    if (was) {
      this.entries.delete(id);
      this.entries.set(`${id}:${at}`, { ...was, ended: was.ended ?? at });
    }
    this.entries.set(id, { id, url, kind, started: at });
    while (this.entries.size > NETWORK_LIMIT) this.entries.delete(this.entries.keys().next().value!);
  }

  respond(id: string, status: number, cached: boolean): void {
    const e = this.entries.get(id);
    if (e) Object.assign(e, { status, cached });
  }

  finish(id: string, at: number, bytes: number): void {
    const e = this.entries.get(id);
    if (e) Object.assign(e, { ended: at, bytes });
  }

  fail(id: string, at: number): void {
    const e = this.entries.get(id);
    if (e) Object.assign(e, { ended: at, failed: true });
  }

  clear(): void {
    this.entries.clear();
  }

  /** The network action's answer: the matching requests, one per line. */
  read(q: { pattern: string; limit: number; failedOnly: boolean }): { count: number; shown: number; text: string } {
    const pattern = q.pattern.toLowerCase();
    const rows: string[] = [];
    for (const e of this.entries.values()) {
      if (pattern && !e.url.toLowerCase().includes(pattern)) continue;
      const status = e.status ?? 0;
      const failed = status >= 400 || e.failed === true;
      if (q.failedOnly && !failed) continue;
      const t = e.bytes ?? 0;
      const size = e.cached ? "cached" : t ? (t < 1024 ? `${t}B` : `${Math.round(t / 1024)}KB`) : "-";
      const duration = e.ended !== undefined ? Math.round(e.ended - e.started) : 0;
      rows.push(`${status || "-"} ${e.kind} ${duration}ms ${size} ${e.url.slice(0, 300)}${failed ? "  FAILED" : ""}`);
    }
    const shown = rows.slice(-q.limit);
    return { count: rows.length, shown: shown.length, text: shown.join("\n") };
  }
}

/** CDP's resource type as the initiator words the Resource Timing rows use. */
export function resourceKind(type: string | undefined): string {
  switch (type) {
    case "Document":
      return "document";
    case "XHR":
      return "xmlhttprequest";
    case "Fetch":
      return "fetch";
    case "Image":
      return "img";
    case "Stylesheet":
      return "css";
    default:
      return (type ?? "other").toLowerCase();
  }
}
