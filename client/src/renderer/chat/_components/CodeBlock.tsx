import { createContext, memo, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { CopyButton } from "../../ui/CopyButton.tsx";
import { loadHighlighter } from "../../ui/highlighter.ts";
import { TextCache } from "../_lib/textCache.ts";
import styles from "./CodeBlock.module.scss";

/** True inside the trailing markdown block of a still-streaming reply. */
export const StreamingBlock = createContext(false);

/** Highlighted blocks by language and text, the least recently read going first, so a block scrolled back to is drawn at once. */
const highlighted = new TextCache<ReactNode>(300);

/** Delay before highlighting a still-streaming code block, avoiding per-token lowlight spikes. */
const STREAM_HIGHLIGHT_DEBOUNCE_MS = 200;

/** [text] highlighted as [language], as rehype-highlight would, once the highlighter has loaded; null for a language it does not know. */
async function highlight(language: string, text: string, cache: boolean): Promise<ReactNode | null> {
  const key = `${language}\n${text}`;
  const kept = highlighted.get(key);
  if (kept !== undefined) return kept;
  const out = (await loadHighlighter())(language, text);
  if (out !== null && cache) highlighted.set(key, out);
  return out;
}

const kept = (language: string, text: string) => highlighted.get(`${language}\n${text}`);

/**
 * A fenced block in a reply: its language, a copy button, and the code,
 * highlighted once the block comes near the view, so a long chat pays for
 * the blocks that are looked at only.
 */
export const CodeBlock = memo(function CodeBlock(props: { language?: string; text?: string; streaming?: boolean; children: ReactNode }) {
  const code = useRef<HTMLPreElement>(null);
  const ctxStreaming = useContext(StreamingBlock);
  const streaming = props.streaming ?? ctxStreaming;
  const { language, text } = props;
  const canHighlight = Boolean(language && text !== undefined);
  // Once a block has intersected the viewport it stays marked visible so streaming tokens never recreate the observer.
  const [inView, setInView] = useState(() => typeof IntersectionObserver === "undefined");
  // The tokens with the text they are of: a block whose text moved shows that text plain until it is highlighted again, never the last one's tokens.
  const [highlit, setHighlit] = useState<{ of: string; tokens: ReactNode | null } | undefined>(() => {
    const now = language && text !== undefined ? kept(language, text) : undefined;
    return now === undefined || text === undefined ? undefined : { of: text, tokens: now };
  });

  useEffect(() => {
    if (!canHighlight || inView) return;
    const el = code.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const seen = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        seen.disconnect();
        setInView(true);
      },
      { rootMargin: "400px 0px" },
    );
    seen.observe(el);
    return () => seen.disconnect();
  }, [canHighlight, inView]);

  useEffect(() => {
    if (!language || text === undefined) return setHighlit(undefined);
    const now = kept(language, text);
    if (now !== undefined) {
      setHighlit((was) => (was?.of === text && was.tokens === now ? was : { of: text, tokens: now }));
      return;
    }
    if (!inView) return;
    let live = true;
    const run = () => {
      void highlight(language, text, !streaming).then(
        (tokens) => {
          if (live) setHighlit((was) => (was?.of === text && was.tokens === tokens ? was : { of: text, tokens }));
        },
        () => {
          if (live) setHighlit((was) => (was?.of === text && was.tokens === null ? was : { of: text, tokens: null }));
        },
      );
    };
    if (streaming) {
      const timer = setTimeout(run, STREAM_HIGHLIGHT_DEBOUNCE_MS);
      return () => {
        live = false;
        clearTimeout(timer);
      };
    }
    run();
    return () => {
      live = false;
    };
  }, [language, text, streaming, inView]);

  const tokens = highlit && highlit.of === text ? highlit.tokens : undefined;
  return (
    <div className={styles.block}>
      <div className={styles.head}>
        <span className={styles.language}>{props.language}</span>
        {/* Read from the page at the click: the children are highlighted spans, not a string. */}
        <CopyButton text={() => code.current?.textContent ?? ""} />
      </div>
      <pre className={styles.code} ref={code}>
        {language && text !== undefined ? <code className={`hljs language-${language}`}>{tokens ?? text}</code> : props.children}
      </pre>
    </div>
  );
});
