import { Brain } from "lucide-react";

import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { StepRow } from "./StepRow.tsx";
import styles from "./ThinkingStep.module.scss";

/** The agent's reasoning between steps, closed until asked for. */
export function ThinkingStep(props: { message: ChatMessage }) {
  const { text } = props.message;
  // The row shows the thought's first line, so it can be skimmed without opening.
  const firstLine = text.trim().split("\n")[0] ?? "";
  return (
    <StepRow icon={<Brain size={15} />} verb={l10n.thought} detail={firstLine}>
      {text.trim() ? <div className={styles.thought}>{text.trim()}</div> : null}
    </StepRow>
  );
}
