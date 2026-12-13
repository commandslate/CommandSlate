// One comment's body, as its host's page would read: Markdown, with what
// another person wrote kept harmless. HTML is dropped (a bot's <details> and
// <!-- markers --> with it), no picture is fetched (an image shows its alt
// text), and a link opens in the browser only when it is http(s). A long
// body is cut to a few lines until asked for.
import { memo, useLayoutEffect, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { openPage } from "../../ci/ci.ts";
import { l10n } from "../../l10n.ts";
import { markdownDepth, MAX_MARKDOWN_DEPTH } from "../../plugins/_lib/limits.ts";
import { cx } from "../../ui/cx.ts";
import styles from "./CommentBody.module.scss";

const components: Components = {
  a: ({ href, children }) =>
    href && /^https?:/.test(href) ? (
      <a
        href={href}
        title={href}
        onClick={(e) => {
          e.preventDefault();
          openPage(href);
        }}
      >
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  img: ({ alt }) => (alt ? <span className={styles.alt}>[{alt}]</span> : null),
};

export const CommentBody = memo(function CommentBody(props: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [whole, setWhole] = useState(false);
  const plain = markdownDepth(props.text) > MAX_MARKDOWN_DEPTH;

  // Cut only what runs past the cut: a short body shows no "more".
  useLayoutEffect(() => {
    const el = box.current;
    if (el) setLong(el.scrollHeight > el.clientHeight + 4);
  }, [props.text]);

  return (
    <div className={styles.wrap}>
      <div ref={box} className={cx(styles.body, !whole && styles.cut, plain && styles.plain)} data-cut={(long && !whole) || undefined}>
        {plain ? (
          <p>{props.text}</p>
        ) : (
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} skipHtml>
            {props.text}
          </ReactMarkdown>
        )}
      </div>
      {long && (
        <button className={styles.more} data-action="comment-more" onClick={() => setWhole(!whole)}>
          {whole ? l10n.pullRequests.commentLess : l10n.pullRequests.commentMore}
        </button>
      )}
    </div>
  );
});
