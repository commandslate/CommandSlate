// A reply split into its top-level blocks, so a reply that streams in is
// parsed a block at a time: only the block still being written is parsed
// again, the ones above it come from the cache. Text splits only where
// CommonMark ends every block open before it: at a blank line outside a
// fence, before a line that is not indented, not a list item and not a
// quote, so each block parses as it would in the whole text. Text that can
// reach across blocks (a link or footnote defined elsewhere, raw HTML, which
// may run past a blank line) is one block.

const FENCE_OPENS = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSES = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const LIST_ITEM = /^([-*+]|\d{1,9}[.)])([ \t]|$)/;
const REACHES_ACROSS = /^ {0,3}(\[[^\]\n]*\]:|<)|\[\^/m;

const isBlank = (line: string) => line.trim() === "";

/** [text]'s top-level blocks, in order; the text itself, whole, where it cannot be split. */
export function markdownBlocks(text: string): string[] {
  if (REACHES_ACROSS.test(text)) return [text];
  const lines = text.split("\n");
  const blocks: string[] = [];
  let start = 0;
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (fence !== null) {
      const close = FENCE_CLOSES.exec(line)?.[1];
      if (close && close[0] === fence[0] && close.length >= fence.length) fence = null;
      continue;
    }
    const opens = !isBlank(line) && i > 0 && isBlank(lines[i - 1]!) && !/^[ \t>]/.test(line) && !LIST_ITEM.test(line);
    if (opens && i > start) {
      const block = lines.slice(start, i).join("\n").trimEnd();
      if (block) blocks.push(block);
      start = i;
    }
    fence = FENCE_OPENS.exec(line)?.[1] ?? null;
  }
  const last = lines.slice(start).join("\n");
  if (last.trim() || blocks.length === 0) blocks.push(last);
  return blocks;
}
