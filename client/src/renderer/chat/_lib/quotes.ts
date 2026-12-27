// Passages cited into a message: a selection from a reply, a diff or a file,
// each with the operator's comment on it. They travel in the message's own
// text, after its words, as markdown blockquotes under a line that says where
// each is from, so every agent reads them and no engine has to carry them.
// That text is what the transcript keeps, so a sent message's quotes are read
// back out of it here.

/** Lines of a file, as it is or as a turn changed it. */
export type FileSource = {
  kind: "file" | "diff";
  /** Inside its repo, as the agent would write it. */
  path: string;
  /** The repo's folder name. */
  repo?: string;
  /** The lines quoted, first and last; absent where the view has no line numbers. */
  from?: number;
  to?: number;
  /** A diff's removed lines alone: the numbers are the file's before the change. */
  old?: boolean;
};

/** Where a quote was selected: a reply, a file's lines, or a page in the Browser. */
export type QuoteSource = { kind: "reply" } | { kind: "page"; url: string } | FileSource;

export type Quote = { source: QuoteSource; text: string; comment: string };

/** How many quotes one message takes. */
export const MAX_QUOTES = 6;

/** The longest passage quoted whole; past it the quote keeps its start and says it was cut. */
export const MAX_QUOTE_CHARS = 4000;

const CUT = "…";

/** [text] as a quote holds it: one kind of line break, no blank edges, cut on a line where it runs long. */
export function quotedText(text: string): string {
  const whole = text.replace(/\r\n?/g, "\n").replace(/^\n+|\s+$/g, "");
  if (whole.length <= MAX_QUOTE_CHARS) return whole;
  const kept = whole.slice(0, MAX_QUOTE_CHARS);
  const line = kept.lastIndexOf("\n");
  return `${line > 0 ? kept.slice(0, line) : kept}\n${CUT}`;
}

/** `path`, `path:12` or `path:12-18`. */
export function pathWithLines(source: FileSource): string {
  const { path, from, to } = source;
  if (from === undefined) return path;
  return to === undefined || to === from ? `${path}:${from}` : `${path}:${from}-${to}`;
}

const REPLY = "your reply";
const DIFF = "the diff of ";
const OLD = ", before the change";

/** The line over a quote, as the agent reads it. */
function label(source: QuoteSource): string {
  if (source.kind === "reply") return `> Quote from ${REPLY}:`;
  // An address may hold a backtick, which would end the code it is written in.
  if (source.kind === "page") return `> Quote from the page \`${source.url.replaceAll("`", "%60")}\`:`;
  return `> Quote from ${source.kind === "diff" ? DIFF : ""}\`${pathWithLines(source)}\`${source.repo ? ` in ${source.repo}` : ""}${source.old ? OLD : ""}:`;
}

const LABEL = /^> Quote from (?:(your reply)|(the diff of )?`([^`\n]+)`(?: in (.+?))?(, before the change)?):$/;
const PAGE = /^> Quote from the page `([^`\n]+)`:$/;
const LINES = /^(.+?):(\d+)(?:-(\d+))?$/;

function sourceOf(line: string): QuoteSource | null {
  const page = PAGE.exec(line);
  if (page) return { kind: "page", url: page[1]! };
  const read = LABEL.exec(line);
  if (!read) return null;
  if (read[1]) return { kind: "reply" };
  const lines = LINES.exec(read[3]!);
  const from = lines ? Number(lines[2]) : undefined;
  return {
    kind: read[2] ? "diff" : "file",
    path: lines ? lines[1]! : read[3]!,
    ...(read[4] ? { repo: read[4] } : {}),
    ...(from !== undefined ? { from, to: lines![3] ? Number(lines![3]) : from } : {}),
    ...(read[5] ? { old: true } : {}),
  };
}

/** One quote as it is sent: where it is from, the passage, then the comment on it. */
function block(quote: Quote): string {
  const passage = quote.text.split("\n").map((line) => (line ? `> ${line}` : ">"));
  const comment = quote.comment.trim();
  return [label(quote.source), ...passage, ...(comment ? ["", comment] : [])].join("\n");
}

/** A message's words with its quotes after them, as it is sent. */
export function withQuotes(text: string, quotes: readonly Quote[]): string {
  if (quotes.length === 0) return text;
  return [text.trim(), ...quotes.map(block)].filter(Boolean).join("\n\n");
}

/**
 * A sent message's own words and the quotes it carried. A quote starts at a
 * source line that opens the text or follows a blank line and has a quoted
 * line under it; what follows the passage, up to the next quote, is its
 * comment. Text with no such line is all words.
 */
export function parseQuoted(raw: string): { text: string; quotes: Quote[] } {
  const lines = raw.split("\n");
  const starts: number[] = [];
  lines.forEach((line, at) => {
    if (!line.startsWith("> Quote from ") || !sourceOf(line)) return;
    if ((at === 0 || lines[at - 1]!.trim() === "") && lines[at + 1]?.startsWith(">")) starts.push(at);
  });
  if (starts.length === 0) return { text: raw, quotes: [] };
  const quotes = starts.map((at, n): Quote => {
    const end = starts[n + 1] ?? lines.length;
    let next = at + 1;
    const passage: string[] = [];
    for (; next < end && lines[next]!.startsWith(">"); next++) passage.push(lines[next]!.slice(lines[next]!.startsWith("> ") ? 2 : 1));
    return { source: sourceOf(lines[at]!)!, text: passage.join("\n"), comment: lines.slice(next, end).join("\n").trim() };
  });
  return { text: lines.slice(0, starts[0]).join("\n").trim(), quotes };
}

/** Whether two quotes cite the same passage of the same place. */
export function sameQuote(a: Quote, b: Quote): boolean {
  return a.text === b.text && label(a.source) === label(b.source);
}
