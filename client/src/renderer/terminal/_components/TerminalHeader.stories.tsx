import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn, userEvent, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { l10n } from "../../l10n.ts";
import type { TerminalEntry } from "../TerminalPanel.tsx";
import { TerminalHeader } from "./TerminalHeader.tsx";

const API = "/Users/sample/Workspaces/acme/acme-api";

const zsh: TerminalEntry = { id: "s-zsh", name: "zsh", exited: false, cwd: API };
const test: TerminalEntry = { id: "s-test", name: "cargo test", exited: true, exitCode: 101, cwd: API };

const meta = {
  title: "Terminal/TerminalHeader",
  component: TerminalHeader,
  parameters: mocked({ store: { terminalMax: false } }),
  args: { selected: zsh, all: [zsh, test], renaming: false, onRenaming: fn() },
  argTypes: { renaming: { control: "boolean" }, selected: { control: "object" }, all: { control: "object" } },
  render: function Render(args) {
    const [renaming, setRenaming] = useState(args.renaming);
    return (
      <TerminalHeader
        {...args}
        renaming={renaming}
        onRenaming={(on) => {
          args.onRenaming(on);
          setRenaming(on);
        }}
      />
    );
  },
  decorators: [
    (Story) => (
      <div style={{ width: 560, background: "var(--cs-surface)", border: "1px solid var(--cs-border)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TerminalHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The terminal in use, then New terminal, the options, Maximize and Hide. */
export const Default: Story = {};

/** No terminal yet: the header says so, and the options that need one are off. */
export const Empty: Story = { args: { selected: undefined, all: [] } };

/** Maximised: the button restores. */
export const Maximized: Story = { parameters: mocked({ store: { terminalMax: true } }) };

/** The terminal's name as a field, when there is no list to rename it from. */
export const Renaming: Story = { args: { renaming: true } };

/** The options menu: Close exited is on because one has exited. */
export const OptionsOpen: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByTitle(l10n.terminalsOptions));
  },
};

/** The options with nothing exited: Close exited is off. */
export const OptionsNoneExited: Story = {
  args: { all: [zsh] },
  play: OptionsOpen.play,
};
