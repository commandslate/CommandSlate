import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fireEvent, fn } from "storybook/test";

import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { ADDED, BINARY, CHECKOUTS, DELETED, entry, LONG_LINE, MODIFIED, RENAMED, RENAMED_ONLY, THREAD, WORKSPACE } from "../../../../.storybook/fixtures/turns.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { FileCard } from "./FileCard.tsx";

const VIEW = { split: false, wrap: true, hideWhitespace: false, fileList: false };

/** A card that folds and ticks on its own clicks, as Turn diffs keeps it. */
function Interactive(props: Parameters<typeof FileCard>[0]) {
  const [expanded, setExpanded] = useState(props.expanded);
  const [viewed, setViewed] = useState(props.viewed);
  return (
    <FileCard
      {...props}
      expanded={expanded}
      viewed={viewed}
      onToggle={() => setExpanded(!expanded)}
      onViewed={(next) => {
        setViewed(next);
        if (next) setExpanded(false);
      }}
    />
  );
}

const meta = {
  title: "TurnDiffs/FileCard",
  component: FileCard,
  decorators: [(Story) => <div style={{ maxWidth: 820 }}>{Story()}</div>],
  args: {
    entry: entry(MODIFIED),
    turn: 2,
    view: VIEW,
    expanded: true,
    current: false,
    viewed: false,
    reverted: false,
    onToggle: fn(),
    onViewed: fn(),
    onRevert: fn(),
  },
  argTypes: {
    view: { control: "object" },
    entry: { control: false },
    expanded: { control: "boolean" },
    current: { control: "boolean" },
    viewed: { control: "boolean" },
    reverted: { control: "boolean" },
  },
  parameters: mocked({
    store: { workspaceDir: WORKSPACE, threadId: THREAD, checkouts: CHECKOUTS, openInApps: [{ id: "vscode", label: "Visual Studio Code", kind: "editor" }] },
  }),
} satisfies Meta<typeof FileCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Open: how it changed, its path, its counts, Viewed, its tools, and the fold at the far right. */
export const Open: Story = {};

export const Folded: Story = { args: { expanded: false } };

/** The file the keyboard is on. */
export const Current: Story = { args: { current: true } };

/** Ticked as viewed: folded, its name struck through. */
export const Viewed: Story = { args: { viewed: true, expanded: false } };

/** Put back to how the turn found it. */
export const Reverted: Story = { args: { reverted: true, expanded: false } };

export const SideBySide: Story = { args: { view: { ...VIEW, split: true } } };

export const Added: Story = { args: { entry: entry(ADDED) } };

/** Deleted: no Open in the tools. */
export const Deleted: Story = { args: { entry: entry(DELETED) } };

/** Renamed: the old path leads the new. */
export const Renamed: Story = { args: { entry: entry(RENAMED) } };

/** Renamed with no line changed. */
export const RenamedOnly: Story = { args: { entry: entry(RENAMED_ONLY) } };

/** A binary file: no counts, and a note in place of lines. */
export const Binary: Story = { args: { entry: entry(BINARY) } };

/** The tools menu, open: open in the Explorer and the editor, copy the diff, ask the agent, revert. */
export const ToolsMenu: Story = { play: clickFirst('[data-action="file-tools"]') };

/** A right click on the head: fold, Viewed, open it, copy its path or diff, ask the agent, revert. */
export const RightClickMenu: Story = {
  args: { expanded: false },
  play: ({ canvasElement }) => {
    const head = canvasElement.querySelector<HTMLElement>('[data-action="toggle-file"]');
    if (head) fireEvent.contextMenu(head, { clientX: head.getBoundingClientRect().left + 60, clientY: head.getBoundingClientRect().bottom });
  },
};

/** A deep path cut short in a narrow pane. */
export const Narrow: Story = {
  args: { entry: entry(LONG_LINE), expanded: false },
  decorators: [(Story) => <div style={{ width: 300 }}>{Story()}</div>],
};

/** Click the head to fold it, Viewed to tick it. */
export const Clickable: Story = { render: (args) => <Interactive {...args} /> };
