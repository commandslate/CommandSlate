// Atlassian Document Format, which Jira Cloud answers with, as the Markdown
// the rest of the mod reads; and Markdown to ADF, the other way, for what
// is filed there.
"use strict";

const Adf = (() => {
  const FENCE = /^\s*(```|~~~)\s*([\w+#.-]*)\s*$/;
  const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
  const BULLET = /^\s*[-*+]\s+(.*)$/;
  const ORDERED = /^\s*(\d{1,9})[.)]\s+(.*)$/;
  const QUOTE = /^\s*>\s?(.*)$/;

  /** Three or more of one of `-*_`, spaces between. */
  function isRule(line) {
    const marks = [...line].filter((c) => !/\s/.test(c));
    return marks.length >= 3 && "-*_".includes(marks[0]) && marks.every((c) => c === marks[0]);
  }

  const paragraph = (content) => ({ type: "paragraph", content });

  /** [markdown] as an ADF `doc`. Covers what agents write; anything else passes as typed, and lists stay flat. */
  function fromMarkdown(markdown) {
    const blocks = mdBlocks(String(markdown).replace(/\r\n/g, "\n").split("\n"));
    return { type: "doc", version: 1, content: blocks.length ? blocks : [paragraph([])] };
  }

  function mdBlocks(lines) {
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i++;
        continue;
      }
      const fence = FENCE.exec(line);
      if (fence) {
        const marker = fence[1];
        const code = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(marker)) code.push(lines[i++]);
        i++;
        const text = code.join("\n");
        const node = { type: "codeBlock", content: text ? [{ type: "text", text }] : [] };
        if (fence[2]) node.attrs = { language: fence[2] };
        out.push(node);
        continue;
      }
      const h = HEADING.exec(line);
      if (h) {
        out.push({ type: "heading", attrs: { level: h[1].length }, content: mdInline(h[2], []) });
        i++;
        continue;
      }
      if (isRule(line)) {
        out.push({ type: "rule" });
        i++;
        continue;
      }
      if (BULLET.test(line) || ORDERED.test(line)) {
        const ordered = !BULLET.test(line);
        const start = ordered ? Number(ORDERED.exec(line)?.[1] ?? 1) || 1 : 1;
        const items = [];
        while (i < lines.length) {
          const l = lines[i];
          const m = ordered ? ORDERED.exec(l)?.[2] : BULLET.exec(l)?.[1];
          if (m !== undefined) items.push([m]);
          else if (l.trim() && items.length && /^\s/.test(l) && !BULLET.test(l) && !ORDERED.test(l)) items[items.length - 1].push(l.trim());
          else break;
          i++;
        }
        const node = { type: ordered ? "orderedList" : "bulletList", content: items.map((item) => ({ type: "listItem", content: [paragraph(inlineLines(item))] })) };
        if (ordered && start !== 1) node.attrs = { order: start };
        out.push(node);
        continue;
      }
      if (QUOTE.test(line)) {
        const quoted = [];
        while (i < lines.length) {
          const c = QUOTE.exec(lines[i]);
          if (!c) break;
          quoted.push(c[1]);
          i++;
        }
        const inner = mdBlocks(quoted);
        out.push({ type: "blockquote", content: inner.length ? inner : [paragraph([])] });
        continue;
      }
      const para = [];
      while (i < lines.length) {
        const l = lines[i];
        if (!l.trim() || FENCE.test(l) || HEADING.test(l) || BULLET.test(l) || ORDERED.test(l) || QUOTE.test(l) || (para.length && isRule(l))) break;
        para.push(l.trim());
        i++;
      }
      out.push(paragraph(inlineLines(para)));
    }
    return out;
  }

  /** One paragraph's lines, kept as the lines they were typed as. */
  function inlineLines(lines) {
    const out = [];
    lines.forEach((line, i) => {
      if (i > 0) out.push({ type: "hardBreak" });
      out.push(...mdInline(line, []));
    });
    return out;
  }

  const link = (href) => ({ type: "link", attrs: { href } });

  /** The inline pattern without look-arounds, which the emphasis arms check by hand (emFits). */
  const INLINE = new RegExp(
    [
      "`([^`]+)`",
      "\\[([^\\]]+)\\]\\(\\s*<?([^)\\s>]+)>?\\s*\\)",
      "\\*\\*(.+?)\\*\\*",
      "__(.+?)__",
      "~~(.+?)~~",
      "\\*([^\\s*](?:.*?[^\\s*])?)\\*",
      "_([^\\s_](?:.*?[^\\s_])?)_",
      "<(https?://[^\\s<>]+)>",
      "(https?://[^\\s<>]*[^\\s<>.,;:!?)\\]'\"])",
    ].join("|"),
    "gu",
  );

  const wordChar = (c) => c !== undefined && /[\p{Alphabetic}\p{N}_]/u.test(c);

  /** The guards on `*em*` and `_em_`: not inside a word (nor next to another `*` for the star). */
  function emFits(text, start, end, star) {
    const before = [...text.slice(Math.max(0, start - 2), start)].pop();
    const after = [...text.slice(end, end + 2)][0];
    const starAt = (c) => star && c === "*";
    return !wordChar(before) && !starAt(before) && !wordChar(after) && !starAt(after);
  }

  function mdInline(text, marks) {
    const out = [];
    const plain = (s) => {
      if (!s) return;
      const node = { type: "text", text: s };
      if (marks.length) node.marks = marks;
      out.push(node);
    };
    const withMark = (mark) => [...marks, mark];
    let at = 0;
    let from = 0;
    const re = new RegExp(INLINE.source, INLINE.flags);
    for (;;) {
      re.lastIndex = from;
      const m = re.exec(text);
      if (!m) break;
      const start = m.index;
      const end = start + m[0].length;
      const star = m[7] !== undefined ? true : m[8] !== undefined ? false : null;
      if (star !== null && !emFits(text, start, end, star)) {
        // Not emphasis here: the marker is text, and the search goes on after it.
        from = start + 1;
        continue;
      }
      plain(text.slice(at, start));
      at = end;
      from = end === start ? end + 1 : end;
      if (m[1] !== undefined) {
        // Jira lets code carry a link and nothing else.
        out.push({ type: "text", text: m[1], marks: [{ type: "code" }, ...marks.filter((mk) => mk.type === "link")] });
      } else if (m[2] !== undefined && m[3] !== undefined) {
        out.push(...mdInline(m[2], withMark(link(m[3]))));
      } else if (m[4] !== undefined || m[5] !== undefined) {
        out.push(...mdInline(m[4] ?? m[5], withMark({ type: "strong" })));
      } else if (m[6] !== undefined) {
        out.push(...mdInline(m[6], withMark({ type: "strike" })));
      } else if (m[7] !== undefined || m[8] !== undefined) {
        out.push(...mdInline(m[7] ?? m[8], withMark({ type: "em" })));
      } else if (m[9] !== undefined || m[10] !== undefined) {
        const url = m[9] ?? m[10];
        out.push({ type: "text", text: url, marks: [...marks.filter((mk) => mk.type !== "link"), link(url)] });
      }
    }
    plain(text.slice(at));
    return out;
  }

  /** [doc] as Markdown; null when there is no text. */
  function toMarkdown(doc) {
    if (typeof doc === "string") return doc.trim() ? doc : null;
    const out = { text: "" };
    block(doc, out, "");
    const text = out.text.replace(/\n{3,}/g, "\n\n").trim();
    return text ? text : null;
  }

  const content = (node) => (Array.isArray(node?.content) ? node.content : []);
  const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

  function nested(node) {
    const inner = { text: "" };
    for (const child of content(node)) block(child, inner, "");
    return inner.text.trim();
  }

  function block(node, out, indent) {
    if (!isObject(node)) return;
    const attrs = isObject(node.attrs) ? node.attrs : {};
    const kind = typeof node.type === "string" ? node.type : "";
    switch (kind) {
      case "paragraph":
        out.text += `${indent}${inline(node)}\n\n`;
        return;
      case "heading": {
        const level = Math.min(6, Math.max(1, Number.isInteger(attrs.level) ? attrs.level : 1));
        out.text += `${indent}${"#".repeat(level)} ${inline(node)}\n\n`;
        return;
      }
      case "bulletList":
      case "orderedList": {
        let n = Number.isInteger(attrs.order) ? attrs.order : 1;
        for (const item of content(node)) {
          const marker = kind === "orderedList" ? `${n++}. ` : "- ";
          const [first, ...rest] = nested(item).split("\n");
          out.text += `${indent}${marker}${first ?? ""}\n`;
          for (const line of rest.filter((l) => l.trim())) out.text += `${indent}${" ".repeat(marker.length)}${line}\n`;
        }
        out.text += "\n";
        return;
      }
      case "codeBlock":
        out.text += `${indent}\`\`\`${typeof attrs.language === "string" ? attrs.language : ""}\n${inline(node)}\n${indent}\`\`\`\n\n`;
        return;
      case "blockquote":
        for (const line of nested(node).split("\n")) out.text += `${indent}> ${line}\n`;
        out.text += "\n";
        return;
      case "rule":
        out.text += `${indent}---\n\n`;
        return;
      case "mediaSingle":
      case "mediaGroup":
      case "media":
        return;
      case "blockCard":
      case "embedCard":
        if (typeof attrs.url === "string") out.text += `${indent}${attrs.url}\n\n`;
        return;
      case "table":
        for (const row of content(node)) {
          const cells = content(row).map((cell) => content(cell).map(inline).join(" ").trim());
          out.text += `${indent}| ${cells.join(" | ")} |\n`;
        }
        out.text += "\n";
        return;
      default: {
        const children = content(node);
        if (children[0]?.type === "text") out.text += `${indent}${inline(node)}\n\n`;
        else for (const child of children) block(child, out, indent);
      }
    }
  }

  function inline(node) {
    let out = "";
    for (const child of content(node).filter(isObject)) {
      const attrs = isObject(child.attrs) ? child.attrs : {};
      switch (child.type) {
        case "text": {
          let text = typeof child.text === "string" ? child.text : "";
          let href = null;
          for (const mark of Array.isArray(child.marks) ? child.marks : []) {
            if (mark?.type === "code") text = `\`${text}\``;
            else if (mark?.type === "strong") text = `**${text}**`;
            else if (mark?.type === "em") text = `_${text}_`;
            else if (mark?.type === "strike") text = `~~${text}~~`;
            else if (mark?.type === "link") href = typeof mark.attrs?.href === "string" ? mark.attrs.href : href;
          }
          out += href !== null ? `[${text}](${href})` : text;
          break;
        }
        case "hardBreak":
          out += "\n";
          break;
        case "mention":
          out += typeof attrs.text === "string" ? attrs.text : "@someone";
          break;
        case "emoji":
          out += typeof attrs.text === "string" ? attrs.text : typeof attrs.shortName === "string" ? attrs.shortName : "";
          break;
        case "inlineCard":
          out += typeof attrs.url === "string" ? attrs.url : "";
          break;
        case "date": {
          const millis = typeof attrs.timestamp === "string" ? Number.parseInt(attrs.timestamp, 10) : Number.isInteger(attrs.timestamp) ? attrs.timestamp : NaN;
          if (Number.isFinite(millis)) out += new Date(millis).toISOString().slice(0, 10);
          break;
        }
        case "status":
          if (typeof attrs.text === "string") out += `[${attrs.text}]`;
          break;
        default:
          out += inline(child);
      }
    }
    return out;
  }

  return { fromMarkdown, toMarkdown };
})();
