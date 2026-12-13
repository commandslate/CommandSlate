import { Check, ChevronRight, LoaderCircle, Minus, X } from "lucide-react";
import { useState } from "react";

import type { ChatMessage } from "../../../engine/wire.ts";
import { took } from "../_lib/steps.ts";
import { formatTook } from "../_lib/took.ts";
import styles from "./SubAgentLogRow.module.scss";

/** What the output of one call shows at most. */
const OUTPUT_CLIP = 3000;

/** `mcp__server__tool` as `tool`, keeping the CLI's own casing. */
function toolName(tool: string): string {
  const cut = tool.lastIndexOf("__");
  return cut < 0 ? tool : tool.slice(cut + 2);
}

function Glyph(props: { step: ChatMessage; agentRunning: boolean }) {
  const { step } = props;
  if (step.result === undefined) return props.agentRunning ? <LoaderCircle size={11} className={styles.spinner} /> : <Minus size={12} className={styles.dim} />;
  return step.resultIsError ? <X size={12} className={styles.failed} /> : <Check size={12} className={styles.passed} />;
}

/**
 * One tool call of a sub-agent as a log line: its state, the tool, what it
 * acted on and how long it took. A click shows what the tool returned. The
 * closed card's tree is `dense`: no time, and nothing to open.
 */
export function SubAgentLogRow(props: { step: ChatMessage; agentRunning: boolean; dense?: boolean }) {
  const { step, dense } = props;
  const [open, setOpen] = useState(false);
  const output = step.result?.trim() ?? "";
  const opens = !dense && output.length > 0;
  const time = dense ? undefined : took(step);
  return (
    <div>
      <button className={styles.row} disabled={!opens} aria-expanded={opens ? open : undefined} onClick={() => setOpen(!open)}>
        <span className={styles.glyph}>
          <Glyph step={step} agentRunning={props.agentRunning} />
        </span>
        <span className={styles.tool}>{toolName(step.tool ?? step.text)}</span>
        <span className={styles.target}>{step.detail}</span>
        {time !== undefined && <span className={styles.took}>{formatTook(time)}</span>}
        {opens && <ChevronRight size={12} className={styles.chevron} />}
      </button>
      {open && (
        <pre className={styles.output} data-failed={step.resultIsError || undefined}>
          {output.length <= OUTPUT_CLIP ? output : `${output.slice(0, OUTPUT_CLIP)}\n...`}
        </pre>
      )}
    </div>
  );
}

/** The agent's reasoning as one dim line; a click shows all of it. */
export function SubAgentThinkingRow(props: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button className={styles.thinking} aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className={styles.glyph}>∴</span>
      <span className={open ? styles.thoughtOpen : styles.thought}>{props.text.trim()}</span>
    </button>
  );
}
