import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { deckStrip, threadStore } from "../../../../.storybook/samples/deck.tsx";
import { API_CHECKOUT, gitRead, gitRefused } from "../../../../.storybook/samples/git.ts";
import { DiffView } from "./DiffView.tsx";

const meta = {
  title: "Source Control/DiffView",
  component: DiffView,
  decorators: [deckStrip(420, { padding: 0 })],
  args: { dir: API_CHECKOUT.path, change: { path: "src/server.ts", status: "M", staged: false, untracked: false, conflicted: false } },
  argTypes: { change: { control: "object", description: "Staged diffs the index against HEAD; not staged, the tree against the index." } },
  parameters: { layout: "centered", ...mocked({ store: threadStore(), bridge: { ask: { gitRead: gitRead() } } }) },
} satisfies Meta<typeof DiffView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A modified file from its first hunk on. */
export const Modified: Story = {};

/** An untracked file: every line added. */
export const Untracked: Story = { args: { change: { path: "docs/rate-limits.md", status: "U", staged: false, untracked: true, conflicted: false } } };

/** A deleted file: every line removed. */
export const Deleted: Story = { args: { change: { path: "src/legacy/throttle.ts", status: "D", staged: false, untracked: false, conflicted: false } } };

/** Git refused: its words in place of the diff. */
export const Refused: Story = { parameters: mocked({ bridge: { ask: { gitRead: gitRefused("fatal: ambiguous argument 'src/server.ts': unknown revision or path not in the working tree.") } } }) };

/** Still reading: nothing yet. */
export const Reading: Story = { parameters: mocked({ bridge: { ask: { gitRead: () => undefined } } }) };
