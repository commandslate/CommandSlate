import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import type { ChatMessage } from "../../../engine/wire.ts";
import { toolName } from "../../chat/_lib/approvals.ts";
import markdown from "../../chat/_components/Markdown.module.scss";
import { phoneWords as t } from "../../l10n.ts";
import styles from "./Message.module.scss";

// An agent's words are not to be trusted: markdown draws as elements, any HTML
// in it as the text it is, a picture as its words so none is fetched, and a
// link leaves this page with no word of where from.
const components: Components = {
  a: ({ href, children }) =>
    href && /^https?:/i.test(href) ? (
      <a href={href} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  img: ({ alt }) => <span>{alt}</span>,
  table: ({ children }) => (
    <div className={styles.wide}>
      <table>{children}</table>
    </div>
  ),
};
const GFM = [remarkGfm];

function Step(props: { message: ChatMessage }) {
  const { text, detail, diff, result, tool, resolvedAt, resultIsError, operatorAnswers } = props.message;
  const state = resultIsError && !operatorAnswers ? t.failed : resolvedAt === undefined && result === undefined ? t.running : null;
  const head = (
    <>
      <span className={styles.verb}>{text || (tool ? toolName(tool) : "")}</span>
      {detail && <span className={styles.detail}>{detail}</span>}
      {state && <span className={styles.state}>{state}</span>}
    </>
  );
  if (!diff && !result && !detail && !operatorAnswers) return <div className={styles.step}>{head}</div>;
  return (
    <details className={styles.step} data-failed={state === t.failed || undefined}>
      <summary>{head}</summary>
      {detail && <pre>{detail}</pre>}
      {operatorAnswers?.map((a, i) => (
        <p key={i}>
          {a.question} <strong>{a.answer}</strong>
        </p>
      ))}
      {diff && <pre aria-label={t.change}>{diff}</pre>}
      {result && !operatorAnswers && <pre aria-label={t.result}>{result}</pre>}
    </details>
  );
}

/** One message or step of a chat. */
export const Message = memo(function Message(props: { message: ChatMessage }) {
  const { kind, text, cancelled } = props.message;
  switch (kind) {
    case "user":
    case "relay":
      return (
        <div className={styles.mine} data-message={kind} aria-label={t.you}>
          {text}
        </div>
      );
    case "assistant":
      return (
        <div className={`${markdown.markdown} ${styles.words}`} data-message={kind}>
          <ReactMarkdown remarkPlugins={GFM} components={components}>
            {text}
          </ReactMarkdown>
        </div>
      );
    case "thinking":
      return text.trim() === "" ? null : (
        <details className={styles.step}>
          <summary>
            <span className={styles.verb}>{t.thinking}</span>
          </summary>
          <p>{text}</p>
        </details>
      );
    case "tool":
      return <Step message={props.message} />;
    case "error":
      return <p className={cancelled ? styles.quiet : styles.error}>{cancelled ? t.stopped : text}</p>;
    case "compaction":
      return <p className={styles.quiet}>{t.compacted}</p>;
  }
});
