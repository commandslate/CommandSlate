import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fireEvent, fn, within } from "storybook/test";

import type { TerminalEntry } from "../TerminalPanel.tsx";
import { TerminalList } from "./TerminalList.tsx";

const API = "/Users/sample/Workspaces/acme/acme-api";
const WEB = "/Users/sample/Workspaces/acme/acme-web";

const zsh: TerminalEntry = { id: "s-zsh", name: "zsh", exited: false, cwd: API };
const dev: TerminalEntry = { id: "s-dev", name: "npm run dev", exited: false, cwd: WEB };
const test: TerminalEntry = { id: "s-test", name: "cargo test", exited: true, exitCode: 101, cwd: API };
const logs: TerminalEntry = { id: "s-logs", name: "tail -f logs/api.log", exited: false, cwd: API };
const done: TerminalEntry = { id: "s-done", name: "make", exited: true, cwd: API };

const meta = {
  title: "Terminal/TerminalList",
  component: TerminalList,
  args: { groups: [[zsh], [dev], [test]], selectedId: "s-zsh", onScreen: ["s-zsh"], renaming: null, onRenaming: fn() },
  argTypes: {
    selectedId: { control: "select", options: [null, "s-zsh", "s-dev", "s-test", "s-logs", "s-done"] },
    renaming: { control: "select", options: [null, "s-zsh", "s-dev", "s-test"] },
    groups: { control: "object" },
    onScreen: { control: "object" },
  },
  render: function Render(args) {
    const [renaming, setRenaming] = useState(args.renaming);
    return (
      <TerminalList
        {...args}
        renaming={renaming}
        onRenaming={(id) => {
          args.onRenaming(id);
          setRenaming(id);
        }}
      />
    );
  },
  decorators: [
    (Story) => (
      <div style={{ width: 220, background: "var(--cs-surface)", border: "1px solid var(--cs-border)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TerminalList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A row per terminal; one has exited with a code. Right-click a row for its menu. */
export const Default: Story = {};

/** Terminals split together share a tree line, and all of them are on screen. */
export const Split: Story = { args: { groups: [[zsh, dev, logs], [test]], selectedId: "s-dev", onScreen: ["s-zsh", "s-dev", "s-logs"] } };

/** Exited, with a code and without one. */
export const Exited: Story = { args: { groups: [[test], [done], [zsh]], selectedId: "s-test", onScreen: ["s-test"] } };

/** A row being renamed. */
export const Renaming: Story = { args: { renaming: "s-dev" } };

/** Long names truncate before the exit note and the close button. */
export const LongNames: Story = {
  args: {
    groups: [[{ ...dev, name: "npm run dev -- --host 0.0.0.0 --port 5173 --strictPort" }], [{ ...test, name: "cargo test --workspace --all-features -- --nocapture" }]],
    selectedId: "s-dev",
    onScreen: ["s-dev"],
  },
};

/** A split row's menu, opened by a right click: split, unsplit, rename and close. */
export const RowMenu: Story = {
  ...Split,
  play: async ({ canvasElement }) => {
    fireEvent.contextMenu(within(canvasElement).getByText(dev.name));
  },
};
