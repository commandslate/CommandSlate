import { useEffect, useMemo, useRef, type CSSProperties, type ReactNode } from "react";

import { TextCache } from "../chat/_lib/textCache.ts";
import styles from "./Code.module.scss";
import { highlighterNow, useHighlighter } from "./highlighter.ts";

/** Past this a file is shown plain: colouring it would stall the window. */
export const HIGHLIGHT_UP_TO_CHARS = 200_000;

/** Max length of a single line passed to lowlight; longer minified lines stay plain. */
const HIGHLIGHT_LINE_MAX_CHARS = 2_000;

/** LRU cache for highlighted single lines so repeated diff renders are O(1). */
const lineCache = new TextCache<ReactNode>(4000);

/** The language the highlighter is asked for: the name's extension. */
export const languageOf = (fileName: string) => fileName.split(".").at(-1)?.toLowerCase() ?? "";

/**
 * A piece of code coloured alone, by the language its file's name ends in;
 * plain when that is not a known one, too long, or before the highlighter has loaded
 * (a caller reads `useHighlighter` to redraw when it does).
 */
export function highlighted(fileName: string, text: string): ReactNode {
  if (!text || text.length > HIGHLIGHT_LINE_MAX_CHARS) return text;
  const fn = highlighterNow();
  if (!fn) return text;
  const lang = languageOf(fileName);
  const key = `${lang}\n${text}`;
  const hit = lineCache.get(key);
  if (hit !== undefined) return hit;
  const out = fn(lang, text) ?? text;
  lineCache.set(key, out);
  return out;
}

/**
 * A file's text with line numbers, coloured by the language its name ends in
 * when that is a known one. The text is marked as numbered lines, so a
 * selection in it can be cited by line where its view offers that.
 */
export function Code(props: { text: string; fileName: string; line?: number }) {
  const { text, fileName, line } = props;
  const band = useRef<HTMLDivElement>(null);
  // A line asked for is brought to the middle, each time it is asked for.
  useEffect(() => band.current?.scrollIntoView({ block: "center" }), [line, text]);
  const language = languageOf(fileName);
  const lines = useMemo(() => text.replace(/\n$/, "").split("\n").length, [text]);
  const highlight = useHighlighter();
  const body = useMemo(() => {
    if (!highlight || text.length > HIGHLIGHT_UP_TO_CHARS) return text;
    return highlight(language, text) ?? text;
  }, [highlight, text, language]);
  return (
    <div className={styles.code}>
      {line !== undefined && line <= lines && <div className={styles.band} style={{ "--line": line - 1 } as CSSProperties} data-line={line} ref={band} />}
      {/* One column of numbers beside the text, so a selection copies the code alone. */}
      <pre className={styles.numbers} aria-hidden>
        {Array.from({ length: lines }, (_, i) => i + 1).join("\n")}
      </pre>
      <pre className={styles.text} data-cite-lines>
        {body}
      </pre>
    </div>
  );
}
