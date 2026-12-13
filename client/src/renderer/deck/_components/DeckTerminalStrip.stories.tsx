import type { Meta, StoryObj } from "@storybook/react-vite";
import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { deckStrip, threadStore } from "../../../../.storybook/samples/deck.tsx";
import { l10n } from "../../l10n.ts";
import { DeckTerminalStrip, type DeckTerminalTab } from "./DeckTerminalStrip.tsx";

const shell = (n: number): DeckTerminalTab => ({ id: `s-shell-${n}`, label: l10n.deckTerminalShell(n), run: false, exited: false });
const run = (id: string, project: string, action: string, exited = false): DeckTerminalTab => ({ id, label: l10n.deckTerminalRunName(project, action), run: true, exited });

const TABS: DeckTerminalTab[] = [shell(1), shell(2), run("s-run-dev", "acme-api", "dev"), run("s-run-test", "acme-api", "test", true)];

const meta = {
  title: "Deck/DeckTerminalStrip",
  component: DeckTerminalStrip,
  decorators: [deckStrip(480)],
  args: { tabs: TABS, selected: "s-shell-1" },
  argTypes: {
    tabs: { control: "object" },
    selected: { control: "select", options: [null, ...TABS.map((t) => t.id)] },
  },
  // A tab's select, close and the new button write the store's deck Terminal.
  parameters: { layout: "centered", ...mocked({ store: threadStore() }) },
} satisfies Meta<typeof DeckTerminalStrip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Two shells, the agent's dev server, and a test run that has ended (its output kept). Point at a tab to show its close. */
export const ShellsAndRuns: Story = {};

/** A run in front. */
export const RunSelected: Story = { args: { selected: "s-run-dev" } };

/** One shell: the strip at its smallest. */
export const OneShell: Story = { args: { tabs: [shell(1)], selected: "s-shell-1" } };

/** No terminal yet: only the new button. */
export const Empty: Story = { args: { tabs: [], selected: null } };

/** Renamed tabs and long run names. */
export const LongNames: Story = {
  args: {
    tabs: [
      { id: "a", label: "database migrations and seed data", run: false, exited: false },
      run("b", "acme-web-storefront", "storybook:build-static"),
      run("c", "acme-api", "integration-tests:watch", true),
    ],
    selected: "a",
  },
};

/** Too many for the strip: the rest fold behind a menu listing every terminal, the one on screen always out. */
export const Folded: Story = {
  decorators: [deckStrip(260)],
  args: { tabs: [...TABS, shell(3), shell(4)], selected: "s-run-dev" },
};

/** The fold's menu, open, with a tick on the one on screen. */
export const FoldedMenuOpen: Story = {
  ...Folded,
  // The fold's button shows once the strip has measured its tabs.
  play: clickFirst('[data-action="deck-terminal-all"]'),
};
