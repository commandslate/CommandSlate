import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";

import { l10n } from "../l10n.ts";
import styles from "./CopyButton.module.scss";

/**
 * Copies some text, and shows a tick for a moment so the click is seen to
 * land. `text` may be a function, for text only known at the click.
 */
export function CopyButton(props: { text: string | (() => string); label?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = () => {
    const text = typeof props.text === "function" ? props.text() : props.text;
    void navigator.clipboard.writeText(text).then(() => setCopied(true));
  };
  return (
    <button className={styles.copy} title={copied ? l10n.copied : (props.label ?? l10n.copy)} data-action="copy" onClick={copy}>
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}
