import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { cx } from "../../ui/cx.ts";
import { markdownDepth, MAX_MARKDOWN_DEPTH } from "../_lib/limits.ts";
import styles from "./PluginMarkdown.module.scss";

// A link in a plugin goes nowhere and an image shows nothing: a Button opens
// links, an Image shows pictures. HTML in the text stays text, since there
// is no raw-HTML plugin.
const components: Components = {
  a: ({ children }) => <span className={styles.link}>{children}</span>,
  img: () => null,
};

/**
 * A Text's Markdown: headings, emphasis, lists, tables and code. Text
 * nested past `MAX_MARKDOWN_DEPTH` is drawn as it is written, since the
 * parser recurses once per level and deep enough text overflows the stack.
 */
export const PluginMarkdown = memo(function PluginMarkdown(props: { text: string; caption?: boolean }) {
  const plain = markdownDepth(props.text) > MAX_MARKDOWN_DEPTH;
  return (
    <div className={cx(styles.markdown, props.caption && styles.caption, plain && styles.plain)}>
      {plain ? (
        <p>{props.text}</p>
      ) : (
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
          {props.text}
        </ReactMarkdown>
      )}
    </div>
  );
});
