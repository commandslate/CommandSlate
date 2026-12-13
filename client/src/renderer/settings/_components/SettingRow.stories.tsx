import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

import { settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Note } from "../../ui/Text.tsx";
import { TextArea } from "../../ui/TextArea.tsx";
import { SettingAdvanced, SettingBlock, SettingGroup, SettingPart, SettingRow, SettingsSearchContext } from "./SettingRow.tsx";

/** A switch that moves when clicked, so a row can be tried in the canvas. */
function LiveSwitch(props: { label: string; on?: boolean; disabled?: boolean }) {
  const [on, setOn] = useState(props.on ?? true);
  return <Switch on={on} label={props.label} disabled={props.disabled} onChange={setOn} />;
}

const meta = {
  title: "Settings/SettingRow",
  component: SettingRow,
  decorators: [settingsColumn],
  args: {
    name: l10n.prefs.keepAgentsRunning,
    about: l10n.prefs.keepAgentsRunningSubtitle,
    disabled: false,
    children: null,
  },
  argTypes: {
    name: { control: "text" },
    about: { control: "text" },
    disabled: { control: "boolean" },
    children: { control: false },
  },
  render: (args) => (
    <SettingRow {...args}>
      <LiveSwitch label={args.name} disabled={args.disabled} />
    </SettingRow>
  ),
} satisfies Meta<typeof SettingRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A name, what it does, and a switch at the right edge. */
export const Default: Story = {};

export const WithoutAbout: Story = { args: { name: l10n.prefs.sidebarTeam, about: undefined } };

/** An inert row: its words fade with its control. */
export const Disabled: Story = { args: { name: l10n.prefs.suspendQuiet, about: l10n.prefs.suspendQuietSubtitle, disabled: true } };

/** A setting changed from its default: a dot after its name, and a quiet Reset before its control. */
export const Changed: Story = { args: { changed: true, onReset: () => {} } };

/** A changed row too narrow for its words: Reset keeps its place beside the control. */
export const ChangedLongText: Story = {
  args: {
    changed: true,
    onReset: () => {},
    name: `${l10n.prefs.hideClaudeAttribution} ${l10n.prefs.hideClaudeAttribution}`,
    about: `${l10n.prefs.keepAgentsRunningSubtitle} ${l10n.prefs.keepAgentsRunningSubtitle}`,
  },
};

/** A row whose control is a select. */
export const WithSelect: Story = {
  render: (args) => (
    <SettingRow {...args} name={l10n.prefs.suspendAfter}>
      <Select
        label={l10n.prefs.suspendAfter}
        value="30"
        disabled={args.disabled}
        options={[5, 10, 30].map((minutes) => ({ value: String(minutes), label: l10n.prefs.durationMinutes(minutes) }))}
        onChange={() => {}}
      />
    </SettingRow>
  ),
};

/** A row whose control is a button. */
export const WithButton: Story = {
  render: (args) => (
    <SettingRow {...args} name={l10n.keys.resetAll} about={l10n.keys.resetAllSubtitle}>
      <Button disabled={args.disabled}>{l10n.keys.resetAll}</Button>
    </SettingRow>
  ),
};

/** Long words wrap in their column; the control keeps its place at the right. */
export const LongText: Story = {
  args: {
    name: `${l10n.prefs.keepAgentsRunning} ${l10n.prefs.keepAgentsRunning}`,
    about: `${l10n.prefs.keepAgentsRunningSubtitle} ${l10n.prefs.keepAgentsRunningSubtitle}`,
  },
};

/** A changed block: the dot after its name, Reset at the right of its words. */
export const BlockChanged: StoryObj<typeof SettingBlock> = {
  render: () => (
    <SettingBlock name={l10n.prefs.customPromptTitle} about={l10n.prefs.customPromptSubtitle} changed onReset={() => {}}>
      <TextArea rows={4} defaultValue="Answer in British English." />
    </SettingBlock>
  ),
};

/** A block: its words, then a wide control across the row below them. */
export const Block: StoryObj<typeof SettingBlock> = {
  render: () => (
    <SettingBlock name={l10n.prefs.customPromptTitle} about={l10n.prefs.customPromptSubtitle}>
      <TextArea rows={4} placeholder={l10n.prefs.customPromptPlaceholder} />
    </SettingBlock>
  ),
};

/** A block with words only, as a group's lead note. */
export const BlockWordsOnly: StoryObj<typeof SettingBlock> = {
  render: () => <SettingBlock about={l10n.prefs.sidebarNote} />,
};

/** A block holding only a control. */
export const BlockControlOnly: StoryObj<typeof SettingBlock> = {
  render: () => (
    <SettingBlock>
      <Note>{l10n.diagnostics.intro}</Note>
    </SettingBlock>
  ),
};

/** A titled group of rows, as a settings page stacks them. */
export const Group: StoryObj<typeof SettingGroup> = {
  render: () => (
    <SettingGroup title={l10n.prefs.background}>
      <SettingRow name={l10n.prefs.keepAgentsRunning} about={l10n.prefs.keepAgentsRunningSubtitle}>
        <LiveSwitch label={l10n.prefs.keepAgentsRunning} />
      </SettingRow>
      <SettingRow name={l10n.prefs.suspendQuiet} about={l10n.prefs.suspendQuietSubtitle}>
        <LiveSwitch label={l10n.prefs.suspendQuiet} on={false} />
      </SettingRow>
      <SettingRow name={l10n.prefs.hideClaudeAttribution} about={l10n.prefs.hideClaudeAttributionSubtitle} disabled>
        <LiveSwitch label={l10n.prefs.hideClaudeAttribution} disabled />
      </SettingRow>
    </SettingGroup>
  ),
};

/** A group of the open space's settings: the tag beside its title says they are saved with the space. */
export const SpaceGroup: StoryObj<typeof SettingGroup> = {
  render: () => (
    <SettingGroup title={l10n.prefs.whileAway} workspace>
      <SettingRow name={l10n.prefs.unapprovedTools} about={l10n.prefs.unapprovedToolsSubtitle}>
        <LiveSwitch label={l10n.prefs.unapprovedTools} on={false} />
      </SettingRow>
    </SettingGroup>
  ),
};

/** The Advanced fold, closed, at the bottom of a page. */
export const Advanced: StoryObj<typeof SettingAdvanced> = {
  render: () => (
    <SettingAdvanced>
      <SettingGroup>
        <SettingRow name={l10n.prefs.autoSyncRemotes} about={l10n.prefs.autoSyncRemotesSubtitle}>
          <LiveSwitch label={l10n.prefs.autoSyncRemotes} />
        </SettingRow>
      </SettingGroup>
    </SettingAdvanced>
  ),
};

/** The fold closed over a changed setting: the dot shows on the fold, so it is not missed. */
export const AdvancedChanged: StoryObj<typeof SettingAdvanced> = {
  render: () => (
    <SettingAdvanced changed>
      <SettingGroup>
        <SettingRow name={l10n.prefs.autoSyncRemotes} about={l10n.prefs.autoSyncRemotesSubtitle} changed onReset={() => {}}>
          <LiveSwitch label={l10n.prefs.autoSyncRemotes} on={false} />
        </SettingRow>
      </SettingGroup>
    </SettingAdvanced>
  ),
};

/** The fold open: its settings show below it, the dot moving to the row that changed. */
export const AdvancedOpen: StoryObj<typeof SettingAdvanced> = {
  render: () => (
    <SettingAdvanced changed open>
      <SettingGroup>
        <SettingRow name={l10n.prefs.autoSyncRemotes} about={l10n.prefs.autoSyncRemotesSubtitle} changed onReset={() => {}}>
          <LiveSwitch label={l10n.prefs.autoSyncRemotes} on={false} />
        </SettingRow>
      </SettingGroup>
    </SettingAdvanced>
  ),
};

/** Two parts of a merged page, each under its own heading, with a rule between. */
export const Parts: StoryObj<typeof SettingPart> = {
  render: () => (
    <>
      <SettingPart id="privacy">
        <SettingGroup title={l10n.prefs.screenSharing}>
          <SettingRow name={l10n.prefs.eventLogTitle} about={l10n.prefs.eventLogOff}>
            <LiveSwitch label={l10n.prefs.eventLogTitle} on={false} />
          </SettingRow>
        </SettingGroup>
      </SettingPart>
      <SettingPart id="diagnostics" title={l10n.settingsParts.diagnostics}>
        <SettingGroup>
          <SettingBlock>
            <Note>{l10n.diagnostics.intro}</Note>
          </SettingBlock>
        </SettingGroup>
      </SettingPart>
    </>
  ),
};

/** Rows under a search for "sync": the one that answers is marked a hit, the rest a miss, which Settings' results hide. */
export const Searched: StoryObj<typeof SettingGroup> = {
  render: () => (
    <SettingsSearchContext.Provider value={{ asked: ["sync"], category: l10n.rail.git }}>
      <SettingGroup title={l10n.prefs.diffs}>
        <SettingRow name={l10n.prefs.diffBase} about={l10n.prefs.diffBaseSubtitle}>
          <LiveSwitch label={l10n.prefs.diffBase} />
        </SettingRow>
        <SettingRow name={l10n.prefs.autoSyncRemotes} about={l10n.prefs.autoSyncRemotesSubtitle}>
          <LiveSwitch label={l10n.prefs.autoSyncRemotes} />
        </SettingRow>
      </SettingGroup>
    </SettingsSearchContext.Provider>
  ),
};

/** A group under the page's own heading, so it has none of its own. */
export const UntitledGroup: StoryObj<typeof SettingGroup> = {
  render: () => (
    <SettingGroup>
      <SettingBlock about={l10n.keys.howTo} />
      <SettingRow name={l10n.keys.resetAll} about={l10n.keys.allDefault}>
        <Button disabled>{l10n.keys.resetAll}</Button>
      </SettingRow>
    </SettingGroup>
  ),
};

/** A group in the light theme and the dark Default together. */
export const BothThemes: StoryObj<typeof SettingGroup> = {
  ...Group,
  parameters: { layout: "fullscreen" },
  globals: { theme: "side-by-side" },
};
