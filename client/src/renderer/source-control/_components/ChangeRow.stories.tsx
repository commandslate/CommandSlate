import type { Meta, StoryObj } from "@storybook/react-vite";
import { fireEvent, fn } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { deckStrip, threadStore } from "../../../../.storybook/samples/deck.tsx";
import { API_CHECKOUT, gitRead } from "../../../../.storybook/samples/git.ts";
import type { Change } from "../gitStatus.ts";
import { ChangeRow } from "./ChangeRow.tsx";

const change = (path: string, status: string, more: Partial<Change> = {}): Change => ({ path, status, staged: false, untracked: false, conflicted: false, ...more });

const meta = {
  title: "Source Control/ChangeRow",
  component: ChangeRow,
  decorators: [deckStrip(420)],
  args: { dir: API_CHECKOUT.path, repo: "acme-api", change: change("src/server.ts", "M"), open: false, onToggle: fn(), onStage: fn(), onUnstage: fn(), onDiscard: fn() },
  argTypes: {
    change: { control: "object", description: "The file, its letter, and which side of the index it is on." },
    open: { control: "boolean", description: "Unfolded on its diff, which it reads from git." },
  },
  parameters: { layout: "centered", ...mocked({ store: threadStore(), bridge: { ask: { gitRead: gitRead() } } }) },
} satisfies Meta<typeof ChangeRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A modified file, not staged: point at it for discard and stage. */
export const Modified: Story = {};

/** Staged: its action is unstage. */
export const Staged: Story = { args: { change: change("src/limits/bucket.ts", "M", { staged: true }) } };

export const Added: Story = { args: { change: change("src/limits/config.ts", "A", { staged: true }) } };

/** Untracked, which reads as added. */
export const Untracked: Story = { args: { change: change("docs/rate-limits.md", "U", { untracked: true }) } };

export const Deleted: Story = { args: { change: change("src/legacy/throttle.ts", "D") } };

/** Changed on both sides. */
export const Conflicted: Story = { args: { change: change("src/server.ts", "!", { conflicted: true }) } };

/** At the top of the checkout: no folder after the name. */
export const AtTheTop: Story = { args: { change: change("README.md", "M") } };

/** A deep path gives way before the letter. */
export const LongPath: Story = { args: { change: change("src/components/checkout/payment/limits/very-long-component-name/RateLimitBanner.tsx", "M") } };

/** Unfolded on its diff. */
export const Open: Story = { args: { open: true } };

/** An untracked file unfolded: every line is new. */
export const OpenUntracked: Story = { args: { change: change("docs/rate-limits.md", "U", { untracked: true }), open: true } };

/** A right click: open the file, show its changes, stage or discard, copy its path. */
export const MenuOpen: Story = {
  play: ({ canvasElement }) => {
    const row = canvasElement.querySelector<HTMLElement>('[data-change="src/server.ts"] button');
    if (row) fireEvent.contextMenu(row, { clientX: row.getBoundingClientRect().left + 40, clientY: row.getBoundingClientRect().bottom });
  },
};
