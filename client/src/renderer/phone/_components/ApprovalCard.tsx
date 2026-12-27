import { useState } from "react";

import type { ToolApproval } from "../../../engine/wire.ts";
import { commandOf, purposeOf, toolName } from "../../chat/_lib/approvals.ts";
import { phoneWords as t } from "../../l10n.ts";
import { useArmed } from "../_lib/useArmed.ts";
import { hasHidden, visible } from "../_lib/visible.ts";
import styles from "./Card.module.scss";

/** Every part of what the tool would be given, whole: the command first, then each other value under its name. */
function partsOf(approval: ToolApproval): { name?: string; value: string }[] {
  const command = commandOf(approval);
  const purpose = purposeOf(approval);
  // Only what is shown elsewhere on the card is left out: a value of a shape nobody expects stays in the list.
  const others = Object.entries(approval.input).filter(([name]) => !(name === "command" && command) && !(name === "description" && purpose));
  return [...(command ? [{ value: command }] : []), ...others.map(([name, value]) => ({ name, value: typeof value === "string" ? value : JSON.stringify(value, null, 2) }))];
}

/** One tool use to allow or deny: exactly what would run or change, with nothing cut and nothing hidden. */
export function ApprovalCard(props: { approval: ToolApproval; more: number; away: boolean; onAnswer: (allow: boolean) => Promise<boolean> }) {
  const { approval } = props;
  const [busy, setBusy] = useState(false);
  const armed = useArmed();
  const tool = visible(toolName(approval.tool));
  const purpose = purposeOf(approval);
  const parts = partsOf(approval);
  const off = busy || props.away || !armed;
  const answer = (allow: boolean) => {
    setBusy(true);
    // Once answered it goes when the chat says so; only a failure gives the buttons back.
    void props.onAnswer(allow).then((done) => !done && setBusy(false));
  };
  return (
    <section className={styles.card} data-approval={approval.requestId}>
      <h2>{commandOf(approval) ? t.approvalCommand : t.approvalTool(tool)}</h2>
      {purpose && <p>{visible(purpose)}</p>}
      {parts.map(({ name, value }) => (
        <div key={name ?? ""} className={styles.part}>
          {name && <span>{visible(name)}</span>}
          <pre dir="ltr">{visible(value)}</pre>
        </div>
      ))}
      {parts.some((part) => hasHidden(part.value)) && <p className={styles.warning}>{t.approvalHidden}</p>}
      {approval.reason && <p className={styles.quiet}>{visible(approval.reason)}</p>}
      {props.more > 0 && <p className={styles.quiet}>{t.approvalMore(props.more)}</p>}
      <footer>
        <button className={styles.plain} disabled={off} data-action="deny" onClick={() => answer(false)}>
          {t.deny}
        </button>
        <button className={styles.main} disabled={off} data-action="allow" onClick={() => answer(true)}>
          {t.allowOnce}
        </button>
      </footer>
    </section>
  );
}
