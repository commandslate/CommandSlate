// Settings > Agents: everything about how agents behave, in one place. What
// they are told and may ask (this space's), whether they outlive the app and
// sleep when quiet, and what they sign (the app's), then how this space's
// threads and pull requests are written and what agents may run unasked.
import { useEffect, useRef, useState } from "react";

import { AUTO_SUSPEND_GRACE_DEFAULT, useSetting } from "../../lib/settings.ts";
import { l10n } from "../../l10n.ts";
import { useStore } from "../../store.ts";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { TextArea } from "../../ui/TextArea.tsx";
import { useDefaultOf, useSave } from "../_lib/useSave.ts";
import { useWorkspaceSettings, type WorkspaceSettings } from "../_lib/useWorkspaceSettings.ts";
import { PermissionsSection } from "./PermissionsSection.tsx";
import { SettingAdvanced, SettingBlock, SettingGroup, SettingPart, SettingRow } from "./SettingRow.tsx";
import { ThreadsSection } from "./ThreadsSection.tsx";

/** In minutes. */
const GRACE = [5, 10, 20, 30, 60, 120];

/** How long typing rests before the prompt is saved. */
const PROMPT_REST_MS = 600;

export function AgentsSection() {
  return (
    <>
      <SettingPart id="agents">
        <AgentsGroups />
      </SettingPart>
      <SettingPart id="threads" title={l10n.settingsParts.threads}>
        <ThreadsSection />
      </SettingPart>
      <SettingPart id="permissions" title={l10n.settingsParts.permissions}>
        <PermissionsSection />
      </SettingPart>
      <AgentsAdvanced />
    </>
  );
}

/** Standing instructions and questions (this space's), then agents outliving the app and what they sign (the app's). */
export function AgentsGroups() {
  const workspace = useWorkspaceSettings();
  const sessionDaemon = useSetting("sessionDaemon");
  const autoSuspend = useSetting("autoSuspend");
  const storedGrace = useSetting("autoSuspendGraceMinutes");
  const grace = GRACE.includes(storedGrace) ? storedGrace : AUTO_SUSPEND_GRACE_DEFAULT;
  const hideAttribution = useSetting("hideClaudeAttribution");
  const { refused, save } = useSave();
  const defaultOf = useDefaultOf(save);
  const service = useBackgroundService();
  const unattended = useStore((s) => s.status?.capabilities?.includes("tauto2") ?? false);

  return (
    <>
      {workspace.open && !workspace.ready && <Note>{l10n.settingsWorkspaceLoading}</Note>}
      <SettingGroup title={l10n.prefs.customPrompt} workspace>
        {workspace.ready ? (
          <CustomPrompt workspace={workspace} />
        ) : (
          <SettingBlock name={l10n.prefs.customPromptTitle} about={l10n.prefs.customPromptSubtitle} words="custom system prompt">
            <Note>{l10n.prefs.customPromptNoWorkspace}</Note>
          </SettingBlock>
        )}
        <SettingRow name={l10n.prefs.questionsTitle} about={l10n.prefs.questionsSubtitle} disabled={!workspace.ready} words={l10n.prefs.questions} {...workspace.defaultOf("allow_operator_questions")}>
          <Switch
            on={workspace.flag("allow_operator_questions", true)}
            label={l10n.prefs.questionsTitle}
            disabled={!workspace.ready}
            data-setting="allow_operator_questions"
            onChange={(on) => workspace.save("allow_operator_questions", on)}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={l10n.prefs.background}>
        <SettingRow name={l10n.prefs.keepAgentsRunning} about={l10n.prefs.keepAgentsRunningSubtitle} words="daemon background closed quit" {...defaultOf("sessionDaemon")}>
          <Switch on={sessionDaemon} label={l10n.prefs.keepAgentsRunning} data-setting="sessionDaemon" onChange={(on) => save("sessionDaemon", on)} />
        </SettingRow>
        {unattended && service.state?.supported && (
          // Off while agents stop with the app, since nothing would keep it running; one already on can still be switched off.
          <SettingRow
            name={l10n.prefs.backgroundService}
            about={l10n.prefs.backgroundServiceSubtitle}
            disabled={!sessionDaemon && !service.state.on}
            words="automation schedule webhook service startup boot login systemd launchd"
          >
            <Switch
              on={service.state.on}
              label={l10n.prefs.backgroundService}
              disabled={service.busy || (!sessionDaemon && !service.state.on)}
              data-setting="backgroundService"
              onChange={(on) => void service.set(on)}
            />
          </SettingRow>
        )}
        {service.refused && <Refusal>{service.refused}</Refusal>}
        <SettingRow name={l10n.prefs.suspendQuiet} about={l10n.prefs.suspendQuietSubtitle} words="suspend sleep memory idle" {...defaultOf("autoSuspend")}>
          <Switch on={autoSuspend} label={l10n.prefs.suspendQuiet} data-setting="autoSuspend" onChange={(on) => save("autoSuspend", on)} />
        </SettingRow>
        <SettingRow name={l10n.prefs.suspendAfter} disabled={!autoSuspend} words="suspend sleep idle quiet" {...defaultOf("autoSuspendGraceMinutes")}>
          <Select
            label={l10n.prefs.suspendAfter}
            value={String(grace)}
            disabled={!autoSuspend}
            options={GRACE.map((minutes) => ({
              value: String(minutes),
              label: minutes < 60 ? l10n.prefs.durationMinutes(minutes) : l10n.prefs.durationHours(minutes / 60),
            }))}
            onChange={(picked) => save("autoSuspendGraceMinutes", Number(picked))}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={l10n.prefs.commitsAndPrs}>
        <SettingRow name={l10n.prefs.hideClaudeAttribution} about={l10n.prefs.hideClaudeAttributionSubtitle} words="attribution co-author trailer" {...defaultOf("hideClaudeAttribution")}>
          <Switch on={hideAttribution} label={l10n.prefs.hideClaudeAttribution} data-setting="hideClaudeAttribution" onChange={(on) => save("hideClaudeAttribution", on)} />
        </SettingRow>
      </SettingGroup>
      {(refused || workspace.refused) && <Refusal>{refused ?? workspace.refused}</Refusal>}
    </>
  );
}

/** The engine started at sign-in: the system's to keep, so read from it rather than from the settings. */
function useBackgroundService() {
  const [state, setState] = useState<{ supported: boolean; on: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const read = () => window.commandslate.backgroundService().then(setState, () => setState(null));
  useEffect(() => void read(), []);
  const set = async (on: boolean) => {
    setBusy(true);
    setRefused(null);
    try {
      setState(await window.commandslate.setBackgroundService(on));
    } catch (e) {
      setRefused((e as Error).message);
      await read();
    } finally {
      setBusy(false);
    }
  };
  return { state, busy, refused, set };
}

/** What Claude Code is started with, folded away: the claude.ai connectors, which each turn pays for, and Slate Agent. */
function AgentsAdvanced() {
  const connectors = useSetting("loadClaudeAiConnectors");
  const slateAgent = useSetting("slateAgent");
  const { refused, save } = useSave();
  const defaultOf = useDefaultOf(save);
  const reset = defaultOf("loadClaudeAiConnectors");
  const slateReset = defaultOf("slateAgent");
  return (
    <SettingAdvanced changed={reset.changed || slateReset.changed}>
      <SettingGroup>
        <SettingRow name={l10n.prefs.loadClaudeAiConnectors} about={l10n.prefs.loadClaudeAiConnectorsSubtitle} words="claude.ai connectors mcp tokens" {...reset}>
          <Switch on={connectors} label={l10n.prefs.loadClaudeAiConnectors} data-setting="loadClaudeAiConnectors" onChange={(on) => save("loadClaudeAiConnectors", on)} />
        </SettingRow>
        <SettingRow name={l10n.prefs.slateAgent} about={l10n.prefs.slateAgentSubtitle} words="slate-agent lean tokens prompt" {...slateReset}>
          <Switch on={slateAgent} label={l10n.prefs.slateAgent} data-setting="slateAgent" onChange={(on) => save("slateAgent", on)} />
        </SettingRow>
        {refused && <Refusal>{refused}</Refusal>}
      </SettingGroup>
    </SettingAdvanced>
  );
}

/**
 * The workspace's standing instructions, seeded once and saved as typing
 * rests. Saves flow from the box, never back into it, so typing is never
 * overwritten; leaving the page saves what is pending. Reset is the one
 * write that goes into the box: it empties it and drops what is pending.
 */
function CustomPrompt(props: { workspace: WorkspaceSettings }) {
  const { workspace } = props;
  const [typed, setTyped] = useState(() => workspace.text("custom_system_prompt"));
  const pending = useRef<{ timer: number; text: string } | null>(null);
  const saveRef = useRef(workspace.save);
  saveRef.current = workspace.save;
  const flush = () => {
    const was = pending.current;
    if (!was) return;
    window.clearTimeout(was.timer);
    pending.current = null;
    saveRef.current("custom_system_prompt", was.text.trim() ? was.text : null);
  };
  useEffect(() => flush, []);
  const change = (text: string) => {
    setTyped(text);
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = { text, timer: window.setTimeout(flush, PROMPT_REST_MS) };
  };
  const reset = () => {
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = null;
    setTyped("");
    workspace.defaultOf("custom_system_prompt").onReset();
  };
  return (
    <SettingBlock
      name={l10n.prefs.customPromptTitle}
      about={l10n.prefs.customPromptSubtitle}
      words="custom system prompt"
      changed={workspace.defaultOf("custom_system_prompt").changed}
      onReset={reset}
    >
      <TextArea
        rows={6}
        value={typed}
        placeholder={l10n.prefs.customPromptPlaceholder}
        data-setting="custom_system_prompt"
        onChange={(e) => change(e.target.value)}
        onBlur={flush}
      />
    </SettingBlock>
  );
}
