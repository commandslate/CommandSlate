// Settings > Chat: how much of a turn's work a chat shows, how wide it is, what Enter does
// with a message sent while the agent replies, how the card a turn leaves
// is laid out, and how an edit's diff is drawn. The chat's shortcuts stay in Settings > Keyboard.
import { useMemo } from "react";

import { l10n } from "../../l10n.ts";
import { modifiedEnterLabel } from "../../lib/keybindings.ts";
import { TOOL_STEPS, useSetting, useToolSteps, type ToolSteps } from "../../lib/settings.ts";
import { duringReplyOf, steerByHarness, type DuringReply } from "../../lib/steerMode.ts";
import { useStore } from "../../store.ts";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useDefaultOf, useSave } from "../_lib/useSave.ts";
import { ChatDiffsGroup } from "./ChatDiffsGroup.tsx";
import { SettingGroup, SettingRow, type Changed } from "./SettingRow.tsx";
import { TurnCardGroup } from "./TurnCardGroup.tsx";

/** In the order the select lists them: from every step in sight to none. */
const TOOL_STEPS_NAMES: Record<ToolSteps, string> = {
  expanded: l10n.prefs.chatToolStepsExpanded,
  collapsed: l10n.prefs.chatToolStepsCollapsed,
  hideSuccessful: l10n.prefs.chatToolStepsHideSuccessful,
  quiet: l10n.prefs.chatToolStepsQuiet,
};

export function ChatSection() {
  const steps = useToolSteps();
  const fullWidth = useSetting("chatFullWidth");
  const { refused, save } = useSave();
  const defaultOf = useDefaultOf(save);
  return (
    <>
      <SettingGroup>
        <SettingRow name={l10n.prefs.chatToolSteps} about={l10n.prefs.chatToolStepsSubtitle} words="tool steps work log collapsed expanded quiet" {...defaultOf("chatToolSteps")}>
          <Select label={l10n.prefs.chatToolSteps} value={steps} options={TOOL_STEPS.map((value) => ({ value, label: TOOL_STEPS_NAMES[value] }))} onChange={(picked) => save("chatToolSteps", picked)} />
        </SettingRow>
        <SettingRow name={l10n.prefs.chatFullWidth} about={l10n.prefs.chatFullWidthSubtitle} words="wide width column narrow" {...defaultOf("chatFullWidth")}>
          <Switch on={fullWidth} label={l10n.prefs.chatFullWidth} data-setting="chatFullWidth" onChange={(on) => save("chatFullWidth", on)} />
        </SettingRow>
        <SendDuringReplyRow onSave={(value) => save("sendDuringReply", value)} {...defaultOf("sendDuringReply")} />
        {refused && <Refusal>{refused}</Refusal>}
      </SettingGroup>

      <TurnCardGroup />

      <ChatDiffsGroup />
    </>
  );
}

/**
 * What Enter does with a message sent while the agent replies, and how each
 * agent takes it: joins its reply, interrupts its step (steered on Enter only
 * where "Steer, even if it interrupts" is picked), or waits, with why. An
 * engine that cannot send into a running reply leaves it on Queue, and says why.
 */
function SendDuringReplyRow(props: { onSave: (value: DuringReply) => void } & Changed) {
  const platform = useStore((s) => s.machine?.platform);
  const canSteer = useStore((s) => s.status?.capabilities?.includes("queue1") ?? false);
  const providers = useStore((s) => s.providers);
  const capabilities = useStore((s) => s.status?.capabilities);
  const stored = duringReplyOf(useSetting("sendDuringReply"));
  const harnesses = useMemo(() => steerByHarness(providers, capabilities), [providers, capabilities]);
  const picked = canSteer ? stored : "queue";
  const other = modifiedEnterLabel(platform);
  const lead = picked === "queue" ? l10n.keys.sendDuringReplyQueueSubtitle(other) : l10n.keys.sendDuringReplySteerSubtitle(other);
  const about = !canSteer
    ? l10n.keys.sendDuringReplyUnavailable
    : [
        lead,
        harnesses.joins.length > 0 && l10n.keys.sendDuringReplyJoins(harnesses.joins),
        harnesses.interrupts.length > 0 && l10n.keys.sendDuringReplyInterrupts(harnesses.interrupts, picked !== "steer"),
        ...harnesses.waits.map((h) => h.reason ?? l10n.steerNoHarness(h.name)),
      ]
        .filter(Boolean)
        .join(" ");
  // Only an interrupting agent, or a pick of it already stored, makes the third choice mean anything.
  const offersAll = harnesses.interrupts.length > 0 || stored === "steerAll";
  return (
    <SettingRow name={l10n.keys.sendDuringReply} about={about} disabled={!canSteer} words="enter send reply queue steer interrupt" changed={props.changed} onReset={props.onReset}>
      <Select
        label={l10n.keys.sendDuringReply}
        value={picked}
        options={[
          { value: "queue", label: l10n.keys.sendDuringReplyQueue },
          { value: "steer", label: l10n.keys.sendDuringReplySteer },
          ...(offersAll ? [{ value: "steerAll" as const, label: l10n.keys.sendDuringReplySteerAll }] : []),
        ]}
        disabled={!canSteer}
        onChange={props.onSave}
      />
    </SettingRow>
  );
}
