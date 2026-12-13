import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, type ReactNode } from "react";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { BOARD, echoInput, feedTerminals, READY } from "../../../.storybook/mocks/sampleBoard.ts";
import { RUN_CHECKOUTS, RUN_GROUPS } from "../../../.storybook/samples/runTools.ts";
import { seedRunTools } from "../run/_lib/runTools.ts";
import { TerminalPanel } from "./TerminalPanel.tsx";

/** Prints the sample output once the terminals below it are open: a child's effects run first. */
function Fed(props: { children: ReactNode }) {
  useEffect(() => feedTerminals(), []);
  return <>{props.children}</>;
}

/** The panel at the window's foot; a theme picked in the toolbar opens its terminals again in the new colours. */
const foot: Decorator = (Story, context) => {
  // Run Tools keeps its own state; only the story that shows it opens it.
  seedRunTools({ open: context.name === "With Run Tools", checkouts: RUN_CHECKOUTS, groups: RUN_GROUPS, error: null, busy: [] });
  return (
    <div key={String(context.globals.theme)} style={{ display: "flex", flexDirection: "column", height: 320, width: "100%" }}>
      <Fed>
        <Story />
      </Fed>
    </div>
  );
};

const meta = {
  title: "Terminal/TerminalPanel",
  component: TerminalPanel,
  parameters: {
    layout: "fullscreen",
    ...mocked({
      store: { ...BOARD, terminalOpen: true, terminals: ["s-zsh", "s-dev", "s-test"], terminalGroups: [["s-zsh"], ["s-dev"], ["s-test"]], terminalId: "s-zsh" },
      bridge: { methods: { input: echoInput } },
    }),
  },
  decorators: [foot],
} satisfies Meta<typeof TerminalPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Three terminals: the one in use on screen, and the list beside it. Click a row to switch. */
export const Several: Story = {};

/** One terminal: no list, and its name in the header renames on a double click. */
export const One: Story = { parameters: mocked({ store: { terminals: ["s-zsh"], terminalGroups: [["s-zsh"]], terminalId: "s-zsh" } }) };

/** Two terminals split side by side, both on screen, with a third behind them. */
export const Split: Story = {
  parameters: mocked({ store: { terminals: ["s-zsh", "s-dev", "s-test"], terminalGroups: [["s-zsh", "s-dev"], ["s-test"]], terminalId: "s-dev" } }),
};

/** The terminal in use has exited with a code; the list says so. */
export const ExitedSelected: Story = { parameters: mocked({ store: { terminalId: "s-test" } }) };

/** A name the operator gave, in place of the session's label. */
export const Renamed: Story = { parameters: mocked({ store: { terminalNames: { "s-dev": "web dev server" } } }) };

/** Maximised: the header's button restores. */
export const Maximized: Story = { parameters: mocked({ store: { terminalMax: true } }) };

/** Run Tools shown at the left, its header button pressed: the dev servers over the run targets. Click a run for its output. */
export const WithRunTools: Story = {
  parameters: mocked({
    store: { status: { ...READY, capabilities: [...(READY.capabilities ?? []), "runt1"] }, terminalId: "s-dev" },
    bridge: { ask: { runList: () => ({ type: "runList", workspaceDir: BOARD.workspaceDir!, groups: RUN_GROUPS }), runTargets: () => ({ type: "runTargets", workspaceDir: BOARD.workspaceDir!, checkouts: RUN_CHECKOUTS }) } },
  }),
};

/** No terminals: the panel says there are none. */
export const Empty: Story = { parameters: mocked({ store: { terminals: [], terminalGroups: [], terminalId: null } }) };
