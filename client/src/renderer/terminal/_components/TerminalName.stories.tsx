import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn, userEvent, within } from "storybook/test";

import type { TerminalEntry } from "../TerminalPanel.tsx";
import { TerminalName } from "./TerminalName.tsx";

const entry: TerminalEntry = { id: "s-zsh", name: "zsh", exited: false, cwd: "/Users/sample/Workspaces/acme/acme-api" };

const meta = {
  title: "Terminal/TerminalName",
  component: TerminalName,
  args: { entry, renaming: false, onRenaming: fn() },
  argTypes: { renaming: { control: "boolean" }, entry: { control: "object" } },
  decorators: [
    (Story) => (
      <div style={{ width: 240, padding: 8, background: "var(--cs-surface)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TerminalName>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The name, its folder in the tooltip. Double-click it to rename. */
export const Default: Story = {
  render: function Render(args) {
    const [renaming, setRenaming] = useState(args.renaming);
    return (
      <TerminalName
        {...args}
        renaming={renaming}
        onRenaming={(on) => {
          args.onRenaming(on);
          setRenaming(on);
        }}
      />
    );
  },
};

/** Renaming: a field with the name selected; Enter keeps it, Escape drops it. */
export const Renaming: Story = { args: { renaming: true } };

/** A long name truncates. */
export const LongName: Story = { args: { entry: { ...entry, name: "npm run dev -- --host 0.0.0.0 --port 5173 --strictPort --open=false" } } };

/** The double click turns the name into the field. */
export const DoubleClickToRename: Story = {
  ...Default,
  play: async ({ canvasElement }) => {
    await userEvent.dblClick(within(canvasElement).getByText(entry.name));
  },
};
