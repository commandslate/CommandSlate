import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { attachTerminal, deckFrame, SESSIONS, THREAD_ID, threadStore } from "../../../../.storybook/samples/deck.tsx";
import type { DeckTabs } from "../../store.ts";
import { DeckTerminal } from "./DeckTerminal.tsx";

/** The thread's deck Terminal: the store's tabs and sessions, and an engine that attaches each and writes its screen. */
const withTabs = (tabs: DeckTabs, names: Record<string, string> = {}) =>
  mocked({
    store: threadStore({ deckTerminals: { [THREAD_ID]: tabs }, sessions: SESSIONS, terminalNames: names }),
    bridge: { ask: { attach: attachTerminal } },
  });

const meta = {
  title: "Deck/DeckTerminal",
  component: DeckTerminal,
  decorators: [deckFrame(560, 420)],
  parameters: { layout: "centered" },
} satisfies Meta<typeof DeckTerminal>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One shell in the thread's checkout. */
export const OneShell: Story = {
  parameters: withTabs({ ids: ["s-shell-1"], shells: { "s-shell-1": 1 }, active: "s-shell-1", seq: 1 }),
};

/** Two shells and the runs the agent started; a run in front shows its output. */
export const ShellsAndRuns: Story = {
  parameters: withTabs({ ids: ["s-shell-1", "s-shell-2", "s-run-dev", "s-run-test"], shells: { "s-shell-1": 1, "s-shell-2": 2 }, active: "s-run-dev", seq: 2 }),
};

/** A run whose process has ended, its output kept. */
export const RunEnded: Story = {
  parameters: withTabs({ ids: ["s-shell-1", "s-run-test"], shells: { "s-shell-1": 1 }, active: "s-run-test", seq: 1 }),
};

/** A shell the operator renamed. */
export const Renamed: Story = {
  parameters: withTabs({ ids: ["s-shell-1", "s-shell-2"], shells: { "s-shell-1": 1, "s-shell-2": 2 }, active: "s-shell-1", seq: 2 }, { "s-shell-1": "git" }),
};

/** No tab left, as a thread switch can leave it: it asks the engine for a shell, which never answers here. */
export const StartingAShell: Story = {
  parameters: mocked({ store: threadStore({ deckTerminals: {}, sessions: [] }) }),
};
