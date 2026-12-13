import type { Meta, StoryObj } from "@storybook/react-vite";
import { Archive, CornerDownLeft, Folder, Link, MessageSquare, Pin, Search, Settings, SquareTerminal } from "lucide-react";
import { fn } from "storybook/test";

import { l10n } from "../../l10n.ts";
import type { Action, Item } from "../_lib/rank.ts";
import { ItemRow } from "./PaletteRow.tsx";

const ICON = 15;

const THREAD_ACTIONS: Action[] = [
  { label: l10n.paletteOpen, icon: <CornerDownLeft size={ICON} />, run: fn() },
  { label: l10n.threadPin, icon: <Pin size={ICON} />, run: fn() },
  { label: l10n.archive, icon: <Archive size={ICON} />, run: fn(), destructive: true },
];

const thread: Item = {
  id: "thread:t-rate",
  kind: "thread",
  label: "Add rate limiting to the public API",
  icon: <MessageSquare size={ICON} />,
  detail: "acme-api",
  run: fn(),
  actions: THREAD_ACTIONS,
};

const meta = {
  title: "Palette/PaletteRow",
  component: ItemRow,
  args: { item: thread, selected: false, onPick: fn(), onHover: fn() },
  argTypes: { selected: { control: "boolean" }, item: { control: "object" } },
  decorators: [
    (Story) => (
      <div role="listbox" style={{ width: 620, background: "var(--cs-surface)", padding: 6 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ItemRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A thread: its repos beside the title, and its actions behind Tab. */
export const Thread: Story = {};

/** The row the arrow keys are on. */
export const Selected: Story = { args: { selected: true } };

/** A thread waiting on the operator wears the sidebar's state. */
export const NeedsYou: Story = { args: { item: { ...thread, label: "Write the onboarding guide", detail: "acme-docs, acme-web", state: l10n.groupNeedsYou, tone: "needsYou", needsYou: true } } };

export const Working: Story = { args: { item: { ...thread, state: l10n.groupWorking, tone: "working" } } };

export const Archived: Story = { args: { item: { ...thread, label: "Drop the legacy auth endpoint", state: l10n.paletteArchived } } };

/** A command with its live shortcut, and nothing more to do to it. */
export const CommandWithChord: Story = {
  args: { item: { id: "command:search", kind: "command", label: l10n.searchPlaceholder, icon: <Search size={ICON} />, chord: "⌘P", run: fn() } },
};

export const Project: Story = {
  args: { item: { id: "project:acme-api", kind: "project", label: "acme-api", icon: <Folder size={ICON} />, detail: "/Users/sample/Workspaces/acme/acme-api", run: fn() } },
};

/** A long title and detail truncate; the state, chord and kind stay at the right. */
export const LongText: Story = {
  args: {
    selected: true,
    item: {
      ...thread,
      label: "Move every public endpoint behind the new gateway and keep the old routes answering for one more release",
      detail: "acme-api, acme-web, acme-docs, acme-infra, acme-mobile",
      state: l10n.groupWorking,
      tone: "working",
      chord: "⇧⌘K",
    },
  },
};

/** Every kind the palette lists, one under another. */
export const Kinds: Story = {
  parameters: { controls: { disable: true } },
  render: (args) => (
    <>
      <ItemRow {...args} item={thread} selected />
      <ItemRow {...args} item={{ id: "project:acme-web", kind: "project", label: "acme-web", icon: <Folder size={ICON} />, detail: "/Users/sample/Workspaces/acme/acme-web", run: fn() }} />
      <ItemRow {...args} item={{ id: "surface:terminal", kind: "surface", label: l10n.terminal, icon: <SquareTerminal size={ICON} />, chord: "⌃`", run: fn() }} />
      <ItemRow {...args} item={{ id: "command:settings", kind: "command", label: l10n.settings, icon: <Settings size={ICON} />, chord: "⌘,", run: fn() }} />
    </>
  ),
};

/** A row's actions, listed in place of the rows after Tab, without the kind column; the last is destructive. */
export const Actions: Story = {
  parameters: { controls: { disable: true } },
  render: (args) => (
    <>
      {THREAD_ACTIONS.map((action, i) => (
        <ItemRow key={action.label} {...args} plain selected={i === 0} item={{ id: action.label, kind: "thread", label: action.label, icon: action.icon, destructive: action.destructive, run: action.run }} />
      ))}
    </>
  ),
};

/** A row on a page under the search: its detail beside it, and no kind. */
export const Plain: Story = {
  args: { plain: true, item: { id: "newProject:link", kind: "command", label: l10n.paletteSourceLink, icon: <Link size={ICON} />, detail: l10n.paletteSourceLinkDetail, page: "link" } },
};
