// The access toggle on the model picker's foot: whether this workspace's
// agents ask before a tool, or have full access. Full access is the default;
// the engine stores the pick and a chat takes it up when it next starts.
import { Shield, ShieldCheck } from "lucide-react";
import { useState } from "react";

import { l10n } from "../l10n.ts";
import { setApprovalMode, useStore, type ApprovalMode } from "../store.ts";
import { Confirm } from "../ui/Confirm.tsx";
import styles from "./AccessPicker.module.scss";

/** Whether there is a workspace whose access the engine can store. */
export const useAccessServed = () => useStore((s) => s.workspaceDir !== null && (s.status?.capabilities?.includes("wset1") ?? false));

/** The two choices side by side, the one in force lit. `onFull` is asked before full access is turned on. */
export function AccessToggle(props: { onFull: () => void }) {
  const mode = useStore((s) => s.approvalMode);
  const pick = (next: ApprovalMode) => {
    if (next === mode) return;
    if (next === "auto") props.onFull();
    else void setApprovalMode(next);
  };
  return (
    <div className={styles.toggle} role="radiogroup" aria-label={l10n.settingsAccessTitle} data-access={mode}>
      <button className={styles.choice} role="radio" aria-checked={mode === "prompt"} data-action="access-ask" title={l10n.accessAskAbout} onClick={() => pick("prompt")}>
        <ShieldCheck size={13} />
        {l10n.accessAsk}
      </button>
      <button className={styles.choice} role="radio" aria-checked={mode === "auto"} data-action="access-full" title={l10n.accessFullAbout} onClick={() => pick("auto")}>
        <Shield size={13} />
        {l10n.accessFull}
      </button>
    </div>
  );
}

/**
 * The same setting as one chip, for a composer's foot beside the model chip:
 * it names the access in force and a click flips it, asking first before
 * full access. It and the picker's toggle show the workspace's one setting,
 * so a pick in either is the other's. Nothing where no workspace's access
 * can be stored.
 */
export function AccessChip() {
  const served = useAccessServed();
  const mode = useStore((s) => s.approvalMode);
  if (!served) return null;
  return (
    <AccessSwitch
      full={mode === "auto"}
      onPick={(full) => setApprovalMode(full ? "auto" : "prompt")}
      fullAbout={l10n.accessFullAbout}
      askAbout={l10n.accessAskAbout}
      confirmTitle={l10n.accessFullConfirmTitle}
    />
  );
}

/** The chip for any one access setting: a click flips it, asking first before full access. */
export function AccessSwitch(props: { full: boolean; onPick: (full: boolean) => Promise<unknown>; fullAbout: string; askAbout: string; confirmTitle: string }) {
  const { full } = props;
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <button
        className={styles.chip}
        role="switch"
        aria-checked={full}
        aria-label={l10n.settingsAccessTitle}
        title={full ? props.fullAbout : props.askAbout}
        data-action="access-flip"
        data-access={full ? "auto" : "prompt"}
        onClick={() => (full ? void props.onPick(false) : setConfirming(true))}
      >
        {full ? <Shield size={13} /> : <ShieldCheck size={13} />}
        <span className={styles.chipLabel}>{full ? l10n.accessFull : l10n.accessAsk}</span>
      </button>
      {confirming && (
        <Confirm danger title={props.confirmTitle} body={props.fullAbout} action={l10n.accessFull} onConfirm={() => props.onPick(true)} onClose={() => setConfirming(false)} />
      )}
    </>
  );
}

/** The question before the asking is turned off: nothing is asked about after it. */
export function ConfirmFullAccess(props: { onClose: () => void }) {
  return <Confirm danger title={l10n.accessFullConfirmTitle} body={l10n.accessFullAbout} action={l10n.accessFull} onConfirm={() => setApprovalMode("auto")} onClose={props.onClose} />;
}
