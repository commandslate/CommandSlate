import { memo, useContext, useSyncExternalStore, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { PluggableList } from "unified";

import { openChatPage, openPageOnDeck } from "../../store.ts";
import { useDecoded } from "../_lib/decoded.ts";
import { FileLinks } from "../_lib/fileLinks.ts";
import { markdownBlocks } from "../_lib/markdownBlocks.ts";
import { texMath } from "../_lib/texMath.ts";
import { TextCache } from "../_lib/textCache.ts";
import { encodeFileLinkSpaces, isFileShapedHref, parseFileRef } from "../_lib/fileRef.ts";
import { CodeBlock, StreamingBlock } from "./CodeBlock.tsx";
import { FileCode, FileLink } from "./FileLink.tsx";
import styles from "./Markdown.module.scss";

const components: Components = {
  // A fenced block arrives as <pre><code class="language-x">; the pre is replaced whole.
  // It is highlighted there, once it comes near the view.
  pre({ children }) {
    const code = Array.isArray(children) ? children[0] : children;
    const props = (code as { props?: { className?: string; children?: unknown } })?.props;
    const className: string = props?.className ?? "";
    const language = /language-([\w-]+)/.exec(className)?.[1];
    const text = typeof props?.children === "string" ? props.children : undefined;
    return (
      <CodeBlock language={language} text={text}>
        {children}
      </CodeBlock>
    );
  },
  // A link to a page leaves the app: the main process opens it in the
  // browser; in a teammate's chat it opens in the Browser on its deck. One
  // that names a file opens it in the Explorer, and never goes to the
  // system, which would run a script it points at.
  a({ href, children }) {
    const ref = href ? parseFileRef(href, { href: true }) : null;
    if (ref || (href && isFileShapedHref(href))) return <FileLink file={ref}>{children}</FileLink>;
    return <PageLink href={href}>{children}</PageLink>;
  },
  // Inline code that names a file the thread has is a link to it.
  code({ className, children }) {
    const text = typeof children === "string" && !className ? children : null;
    const ref = text ? parseFileRef(text) : null;
    if (!ref) return <code className={className}>{children}</code>;
    return <FileCode file={ref}>{children}</FileCode>;
  },
  // The page lets a plugin's media load from https, so a picture in a reply,
  // an issue or a file would load the moment it draws, carrying whatever
  // its link holds to that host. Only an inline one draws; any other shows
  // its alt text.
  img({ src, alt }) {
    if (typeof src === "string" && src.startsWith("data:")) return <InlinePicture src={src} alt={alt ?? ""} />;
    return alt ? <span>{alt}</span> : null;
  },
  // A wide table scrolls inside itself, not the whole chat.
  table({ children }) {
    return (
      <div className={styles.tableScroll}>
        <table>{children}</table>
      </div>
    );
  },
};

/** A link to a page: beside a teammate's deck, an http(s) page opens in its Browser; anywhere else it leaves the app. */
/** An inline picture, drawn once decoded so its block takes its height in one step. */
function InlinePicture(props: { src: string; alt: string }) {
  return useDecoded(props.src) ? <img src={props.src} alt={props.alt} /> : null;
}

function PageLink(props: { href: string | undefined; children: ReactNode }) {
  const scope = useContext(FileLinks);
  const page = props.href && /^https?:\/\//i.test(props.href) ? props.href : null;
  const beside = scope?.startsWith("teammate:") && page !== null;
  return (
    <a
      href={props.href}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => {
        // A relative target names a file, never a page of the app's own address: the thread's Browser opens it, or nothing does.
        if (!props.href || !/^[a-z][a-z0-9+.-]*:/i.test(props.href)) {
          e.preventDefault();
          if (props.href) void openChatPage(decodeURI(props.href));
          return;
        }
        if (!beside) return;
        e.preventDefault();
        openPageOnDeck(page);
      }}
    >
      {props.children}
    </a>
  );
}

/**
 * A link target that names a file keeps its words, so `a` can tell it from a
 * page: the default drops a `file:` address and a drive path, and the empty
 * link left behind opens the app's own address. Such a target never reaches
 * an anchor: `a` draws it as a FileLink.
 */
const urlTransform = (url: string): string => (isFileShapedHref(url) ? url : defaultUrlTransform(url));

const REMARK: PluggableList = [remarkGfm, remarkMath];
/** Parsed blocks by their text, the least recently read going first: a row scrolled back into view is not parsed again. */
const parsed = new TextCache<ReactNode>(2000);

// TeX is typeset by KaTeX, which loads the first time a block holds math
// (chat/_lib/mathTypeset.ts). Until then such a block draws as prose and is
// not kept, and every Block redraws once it lands.
let rehypeMath: PluggableList | null = null;
let mathPending: Promise<void> | null = null;
const mathListeners = new Set<() => void>();
/** An unescaped `$`: texMath escapes every dollar that is not math. */
const MATH = /(?:^|[^\\])\$/;

/** Fetches KaTeX, once; resolves when math typesets. */
export function loadMath(): Promise<void> {
  return (mathPending ??= import("../_lib/mathTypeset.ts").then(
    (m) => {
      rehypeMath = m.REHYPE_MATH;
      for (const listener of mathListeners) listener();
    },
    (error: unknown) => {
      mathPending = null;
      throw error;
    },
  ));
}

const subscribeMath = (listener: () => void) => {
  mathListeners.add(listener);
  return () => mathListeners.delete(listener);
};
const mathReady = () => rehypeMath !== null;

/** [text] parsed into what draws it, its TeX math typeset. Streaming prefixes skip the LRU cache so older finished blocks are not evicted. */
export function parse(text: string, streaming = false): ReactNode {
  const kept = parsed.get(text);
  if (kept !== undefined) return kept;
  const linked = encodeFileLinkSpaces(text);
  const source = texMath(linked);
  if (rehypeMath === null && MATH.test(source)) {
    void loadMath().catch(() => {});
    return ReactMarkdown({ remarkPlugins: [remarkGfm], components, urlTransform, children: linked });
  }
  const tree = ReactMarkdown({ remarkPlugins: REMARK, rehypePlugins: rehypeMath ?? undefined, components, urlTransform, children: source });
  if (!streaming) parsed.set(text, tree);
  return tree;
}

/** One top-level block; a block that did not change is not drawn again as the reply grows. */
const Block = memo(function Block(props: { text: string; streaming?: boolean }) {
  useSyncExternalStore(subscribeMath, mathReady, mathReady);
  const tree = parse(props.text, props.streaming);
  if (!props.streaming) return tree;
  return <StreamingBlock.Provider value={true}>{tree}</StreamingBlock.Provider>;
});

/** An agent's reply as markdown: GitHub flavour, with highlighted code and typeset math. */
export const Markdown = memo(function Markdown(props: { text: string; streaming?: boolean }) {
  const blocks = markdownBlocks(props.text);
  const last = blocks.length - 1;
  return (
    <div className={styles.markdown}>
      {blocks.map((block, i) => (
        <Block key={i} text={block} streaming={props.streaming && i === last} />
      ))}
    </div>
  );
});
