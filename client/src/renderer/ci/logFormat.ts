// Classifies CI job log lines into scannable kinds and inline spans so step
// headers, test outcomes, errors and warnings stand out without mutating the
// underlying text.

export type LogLineKind = "step" | "command" | "error" | "warning" | "pass" | "muted" | "plain";

export type LogSpanTone = "pass" | "fail" | "warn" | "muted" | "strong" | "accent";

export type LogSpan = {
  text: string;
  tone?: LogSpanTone;
  /** The terminal colour (0-15) the job printed it in, drawn from the theme's own ANSI palette. */
  ansi?: number;
  bold?: boolean;
};

export type FormattedLogLine = {
  kind: LogLineKind;
  spans: LogSpan[];
};

/** A line in place: its 1-based number in the tail, and the section it folds away with. */
export type LogLine = FormattedLogLine & {
  n: number;
  /** The section whose body this line is in. */
  section?: number;
  /** The section this line heads (a step header), which folds the lines under it. */
  opens?: number;
};

/** A step header at [start] and its body, the lines after it to [end] (inclusive). */
export type LogSection = { start: number; end: number };

export type ParsedLog = { lines: LogLine[]; sections: LogSection[] };

// Select Graphic Rendition, the colour codes; and every other CSI sequence, which draws nothing here.
const ANSI_SGR = /\u001b\[([0-9;]*)m/g;
const ANSI_OTHER = /\u001b\[[0-9;?]*[A-Za-z]/g;

/**
 * Splits a line a job printed with colour codes into its plain text and the
 * runs of it each colour covered: 30-37 and 90-97, `38;5;n` for the first 16,
 * bold; backgrounds and true colour are dropped, as the log's own tones read
 * better over the theme than a job's guesses do.
 */
export function readAnsi(raw: string): { plain: string; spans: LogSpan[]; coloured: boolean } {
  if (!raw.includes("\u001b[")) return { plain: raw, spans: [{ text: raw }], coloured: false };
  const spans: LogSpan[] = [];
  let fg: number | undefined;
  let bold = false;
  let coloured = false;
  let plain = "";
  const push = (text: string) => {
    if (!text) return;
    plain += text;
    const span: LogSpan = { text };
    if (fg !== undefined) span.ansi = fg;
    if (bold) span.bold = true;
    spans.push(span);
  };
  let at = 0;
  for (const match of raw.matchAll(ANSI_SGR)) {
    push(raw.slice(at, match.index).replace(ANSI_OTHER, ""));
    at = match.index + match[0].length;
    const codes = match[1] ? match[1].split(";").map(Number) : [0];
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]!;
      if (code === 0) {
        fg = undefined;
        bold = false;
      } else if (code === 1) bold = true;
      else if (code === 22) bold = false;
      else if (code >= 30 && code <= 37) fg = code - 30;
      else if (code >= 90 && code <= 97) fg = code - 90 + 8;
      else if (code === 39) fg = undefined;
      else if (code === 38 || code === 48) {
        // 38;5;n or 38;2;r;g;b (and the same for backgrounds): only a foreground in the first 16 is kept.
        const mode = codes[i + 1];
        if (mode === 5) {
          const n = codes[i + 2];
          if (code === 38) fg = n !== undefined && n < 16 ? n : undefined;
          i += 2;
        } else if (mode === 2) i += 4;
      }
      if (fg !== undefined || bold) coloured = true;
    }
  }
  push(raw.slice(at).replace(ANSI_OTHER, ""));
  return { plain, spans: spans.length ? spans : [{ text: "" }], coloured };
}

/** Fallback strip for GitLab timestamped trace prefixes (`2026-12-09T00:03:44.251037Z 01O `). */
const GITLAB_PREFIX = /^\ufeff?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}) \d{2}[OEoe\d]\+?(?: |$)/;

const RUST_TEST = /^(\s*)(test )(.+?)( \.\.\. )(ok|FAILED|ignored)(.*)$/;
const RUST_RESULT = /^(\s*test result: )(ok|FAILED)(\..*)$/;
const JS_PASS = /^(\s*)([✓✔])(\s+)(.+?)(\s+\([^)]+\))?$/;
const JS_FAIL = /^(\s*)([✕✖✗×])(\s+)(.+?)(\s+\([^)]+\))?$/;
const BUILD_VERB = /^(\s*)(Compiling|Checking|Finished|Running|Downloading|Fresh|Blocking|Doc-tests)(\s+.*)$/;
const ERROR_LINE = /(?:^##\[error\]|^\s*(?:error(?:\[[^\]]+\])?:|Error:|ERROR\b|FAIL(?:ED)?\b|panicked at\b|assertion\b|Expected:|Received:)|\b[1-9]\d*\s+failed\b)/;
const WARNING_LINE = /(?:^##\[warning\]|^\s*(?:warning(?:\[[^\]]+\])?:|WARN(?:ING)?\b))/;
const MUTED_LINE = /^\s*(?:at\s+|-->\s+|note:|help:|\|)/;

/** Splits a Rust test path `mod::tests::case_name` so the leaf name leads visually. */
function rustTestNameSpans(name: string, fail: boolean): LogSpan[] {
  const split = name.lastIndexOf("::");
  if (split === -1) return [{ text: name, tone: fail ? "fail" : "strong" }];
  return [
    { text: name.slice(0, split + 2), tone: "muted" },
    { text: name.slice(split + 2), tone: fail ? "fail" : undefined },
  ];
}

/**
 * Formats one CI log line into a semantic kind and inline spans. A line the
 * job coloured itself keeps the job's colours, and is still classed by its
 * text so an error line is washed as one.
 */
export function formatLogLine(raw: string): FormattedLogLine {
  const { plain, spans, coloured } = readAnsi(raw.replace(GITLAB_PREFIX, ""));
  const formatted = classifyLine(plain);
  return coloured ? { kind: formatted.kind, spans } : formatted;
}

const isStep = (trimmed: string) => trimmed.startsWith("# ") || trimmed.startsWith("##[group]");
const isGroupEnd = (trimmed: string) => trimmed.startsWith("##[endgroup]");

function classifyLine(line: string): FormattedLogLine {
  const trimmed = line.trimStart();

  if (isGroupEnd(trimmed)) return { kind: "muted", spans: [{ text: line, tone: "muted" }] };

  if (isStep(trimmed)) {
    return { kind: "step", spans: [{ text: line, tone: "accent" }] };
  }

  if (trimmed.startsWith("$ ")) {
    const indent = line.slice(0, line.length - trimmed.length);
    return {
      kind: "command",
      spans: [
        ...(indent ? [{ text: indent }] : []),
        { text: "$", tone: "accent" },
        { text: trimmed.slice(1), tone: "strong" },
      ],
    };
  }

  const rustTest = line.match(RUST_TEST);
  if (rustTest) {
    const [, indent, prefix, name, dots, outcome, tail] = rustTest;
    const isFail = outcome === "FAILED";
    const isIgnored = outcome === "ignored";
    const kind: LogLineKind = isFail ? "error" : isIgnored ? "warning" : "pass";
    const outcomeTone: LogSpanTone = isFail ? "fail" : isIgnored ? "warn" : "pass";
    const spans: LogSpan[] = [];
    if (indent) spans.push({ text: indent });
    spans.push({ text: prefix!, tone: "muted" });
    spans.push(...rustTestNameSpans(name!, isFail));
    spans.push({ text: dots!, tone: "muted" });
    spans.push({ text: outcome!, tone: outcomeTone });
    if (tail) spans.push({ text: tail, tone: "muted" });
    return { kind, spans };
  }

  const rustResult = line.match(RUST_RESULT);
  if (rustResult) {
    const [, prefix, outcome, rest] = rustResult;
    const isFail = outcome === "FAILED";
    return {
      kind: isFail ? "error" : "pass",
      spans: [
        { text: prefix!, tone: "muted" },
        { text: outcome!, tone: isFail ? "fail" : "pass" },
        { text: rest! },
      ],
    };
  }

  const jsPass = line.match(JS_PASS);
  if (jsPass) {
    const [, indent, mark, gap, name, timing] = jsPass;
    const spans: LogSpan[] = [];
    if (indent) spans.push({ text: indent });
    spans.push({ text: mark!, tone: "pass" });
    spans.push({ text: `${gap!}${name!}` });
    if (timing) spans.push({ text: timing, tone: "muted" });
    return { kind: "pass", spans };
  }

  const jsFail = line.match(JS_FAIL);
  if (jsFail) {
    const [, indent, mark, gap, name, timing] = jsFail;
    const spans: LogSpan[] = [];
    if (indent) spans.push({ text: indent });
    spans.push({ text: mark!, tone: "fail" });
    spans.push({ text: `${gap!}${name!}`, tone: "fail" });
    if (timing) spans.push({ text: timing, tone: "muted" });
    return { kind: "error", spans };
  }

  if (ERROR_LINE.test(line)) {
    return { kind: "error", spans: [{ text: line, tone: "fail" }] };
  }

  if (WARNING_LINE.test(line)) {
    return { kind: "warning", spans: [{ text: line, tone: "warn" }] };
  }

  const buildVerb = line.match(BUILD_VERB);
  if (buildVerb) {
    const [, indent, verb, rest] = buildVerb;
    const spans: LogSpan[] = [];
    if (indent) spans.push({ text: indent });
    spans.push({ text: verb!, tone: verb === "Finished" ? "pass" : "accent" });
    spans.push({ text: rest! });
    return { kind: "plain", spans };
  }

  if (MUTED_LINE.test(line)) {
    return { kind: "muted", spans: [{ text: line, tone: "muted" }] };
  }

  return { kind: "plain", spans: [{ text: line }] };
}

/** Splits and formats a multi-line log string. */
export function formatLogLines(text: string): FormattedLogLine[] {
  return text.split("\n").map(formatLogLine);
}

/**
 * The log as the viewer draws it: each line numbered, and each step (a
 * `# job / step` header the engine writes where gh's step changes, or an
 * Actions `##[group]`) heading a section of the lines under it, to the next
 * step or its `##[endgroup]`. A header with nothing under it folds nothing.
 */
export function parseLog(text: string): ParsedLog {
  const lines: LogLine[] = formatLogLines(text).map((line, i) => ({ ...line, n: i + 1 }));
  const sections: LogSection[] = [];
  let open: LogSection | undefined;
  const close = (end: number) => {
    if (open && end > open.start) {
      open.end = end;
      lines[open.start]!.opens = sections.length;
      for (let i = open.start + 1; i <= end; i++) lines[i]!.section = sections.length;
      sections.push(open);
    }
    open = undefined;
  };
  const raw = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const trimmed = raw[i]!.replace(GITLAB_PREFIX, "").replace(ANSI_OTHER, "").replace(ANSI_SGR, "").trimStart();
    if (isGroupEnd(trimmed)) close(i);
    else if (isStep(trimmed)) {
      close(i - 1);
      open = { start: i, end: i };
    }
  }
  close(lines.length - 1);
  return { lines, sections };
}
