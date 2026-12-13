// TeX math in markdown, made ready for remark-math. Agents write math four
// ways: $x$ and $$x$$, which remark-math reads, and \(x\) and \[x\], which
// it does not (and which markdown would read as escaped brackets). Those two
// are rewritten as the first two. A lone dollar that is not math, as in
// "costs $5 and $10", is escaped, so prose with prices stays prose: an
// inline $…$ is math only as Pandoc reads it, the opening $ not followed by
// a space and the closing one not preceded by a space nor followed by a
// digit. Code, fenced or inline, is left exactly as it is.

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** [text] with its math in the forms remark-math reads, and every other `$` escaped. */
export function texMath(text: string): string {
  if (!/[$\\]/.test(text)) return text;
  const out: string[] = [];
  let fence: string | null = null;
  let prose: string[] = [];
  const flush = () => {
    if (prose.length > 0) out.push(proseMath(prose.join("\n")));
    prose = [];
  };
  for (const line of text.split("\n")) {
    const mark = FENCE.exec(line)?.[1];
    if (fence !== null) {
      out.push(line);
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null;
      continue;
    }
    if (mark) {
      flush();
      out.push(line);
      fence = mark;
      continue;
    }
    prose.push(line);
  }
  flush();
  return out.join("\n");
}

/** One stretch of text with no fenced code in it. */
function proseMath(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    // Inline code: copied whole, up to the same run of backticks.
    if (c === "`") {
      const run = /^`+/.exec(text.slice(i))![0];
      const end = text.indexOf(run, i + run.length);
      if (end < 0) {
        out += run;
        i += run.length;
        continue;
      }
      out += text.slice(i, end + run.length);
      i = end + run.length;
      continue;
    }
    if (c === "\\") {
      const next = text[i + 1];
      // \[ … \] is display math; on lines of its own it is a math block.
      if (next === "[" || next === "(") {
        const close = next === "[" ? "\\]" : "\\)";
        const end = text.indexOf(close, i + 2);
        const inner = end < 0 ? "" : text.slice(i + 2, end);
        if (end >= 0 && inner.trim() !== "" && !/\n[ \t]*\n/.test(inner)) {
          const after = end + 2;
          if (next === "(") out += `$${inner.trim()}$`;
          else if (startsLine(text, i) && endsLine(text, after)) out += `$$\n${inner.trim()}\n$$`;
          else out += `$$${inner.trim()}$$`;
          i = after;
          continue;
        }
      }
      // Any other escape, \$ among them, stays as written.
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (c === "$") {
      // $$ … $$: display math, kept as written.
      if (text[i + 1] === "$") {
        const end = text.indexOf("$$", i + 2);
        if (end >= 0 && text.slice(i + 2, end).trim() !== "" && !/\n[ \t]*\n/.test(text.slice(i + 2, end))) {
          out += text.slice(i, end + 2);
          i = end + 2;
          continue;
        }
        out += "\\$\\$";
        i += 2;
        continue;
      }
      const end = inlineClose(text, i);
      if (end >= 0) {
        out += text.slice(i, end + 1);
        i = end + 1;
        continue;
      }
      out += "\\$";
      i += 1;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/** Where the $ that closes an inline $ at [open] is, read as Pandoc does; -1 when it is not math. */
function inlineClose(text: string, open: number): number {
  const first = text[open + 1];
  if (first === undefined || /\s/.test(first)) return -1;
  for (let i = open + 1; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\\") {
      i++;
      continue;
    }
    // Inline math stays in its paragraph.
    if (c === "\n" && /^\n[ \t]*(\n|$)/.test(text.slice(i))) return -1;
    if (c !== "$") continue;
    if (text[i + 1] === "$") return -1;
    if (/\s/.test(text[i - 1]!) || /\d/.test(text[i + 1] ?? "")) continue;
    return i;
  }
  return -1;
}

const startsLine = (text: string, at: number) => /(^|\n)[ \t]*$/.test(text.slice(0, at));
const endsLine = (text: string, at: number) => /^[ \t]*(\n|$)/.test(text.slice(at));
