import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import type { CSSProperties } from "react";
import { fireEvent, fn, waitFor } from "storybook/test";

import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { threadStore } from "../../../../.storybook/samples/deck.tsx";
import { API_CHECKOUT, gitRead } from "../../../../.storybook/samples/git.ts";
import type { FileChange, ReviewComment } from "../diffSummary.ts";
import { DiffFile } from "./DiffFile.tsx";

/** The Diff dialog's file list, with the code size the dialog sets. */
const inDialog: Decorator = (Story) => (
  <div style={{ width: 760, background: "var(--cs-surface-overlay)", padding: "var(--cs-space-lg)", borderRadius: "var(--cs-radius-xl)", "--diff-text": "12px" } as CSSProperties}>
    <Story />
  </div>
);

const SERVER: FileChange = { path: "src/server.ts", status: "M", added: 6, removed: 2, binary: false, untracked: false };
const BASE = "3b7f6d2".padEnd(40, "0");

const COMMENTS: ReviewComment[] = [
  { id: "rc-1a2b3c", path: "src/server.ts", line: 15, removed: false, code: ['app.use(logger({ level: "info" }));', "app.use(rateLimit({ perKey: 60, burst: 10 }));"], body: "Read the limits from config rather than fixing them here." },
  { id: "rc-4d5e6f", path: "src/server.ts", line: 20, removed: false, code: ["server.listen(Number(process.env.PORT ?? 8080));"], body: "PORT may be an empty string in CI; fall back on that too." },
];

const meta = {
  title: "Source Control/DiffFile",
  component: DiffFile,
  decorators: [inDialog],
  args: {
    dir: API_CHECKOUT.path,
    file: SERVER,
    scope: "all",
    base: BASE,
    stamp: 0,
    open: true,
    onToggle: fn(),
    onLoaded: fn(),
    comments: [],
    onComment: fn(),
    onRemove: fn(),
  },
  argTypes: {
    file: { control: "object" },
    scope: { control: "inline-radio", options: ["all", "committed", "uncommitted"] },
    open: { control: "boolean", description: "Opened, which reads its lines from git." },
    stamp: { control: { type: "number", min: 0 }, description: "Moves when the changes are reread, so the lines are too." },
    comments: { control: "object" },
  },
  parameters: { layout: "centered", ...mocked({ store: threadStore(), bridge: { ask: { gitRead: gitRead() } } }) },
} satisfies Meta<typeof DiffFile>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Opened on its changed lines; each line takes a comment from its +, its right-click menu, or a drag down the numbers. */
export const Open: Story = {};

/** A line's right-click menu: Comment on line. */
export const LineMenu: Story = {
  play: async ({ canvasElement }) => {
    // The lines draw once git answers; the right click waits for them.
    const line = await waitFor(() => {
      const found = canvasElement.querySelector('[data-line="16"]');
      if (!found) throw new Error("No line 16 yet");
      return found;
    });
    fireEvent.contextMenu(line, { clientX: 120, clientY: 160 });
  },
};

/** Closed: its row with the counts, and Not loaded until it is opened. */
export const Closed: Story = { args: { open: false } };

/** Comments waiting to be sent, each under the last line it is on. */
export const WithComments: Story = { args: { comments: COMMENTS } };

/** A comment being written on a line. */
export const Commenting: Story = {
  // The lines draw once git answers; the click waits for them.
  play: clickFirst('[data-line="16"] [data-action="comment-line"]'),
};

/** A new file. */
export const Added: Story = { args: { file: { path: "docs/rate-limits.md", status: "A", added: 6, removed: 0, binary: false, untracked: true } } };

/** A deleted file. */
export const Deleted: Story = { args: { file: { path: "src/legacy/throttle.ts", status: "D", added: 0, removed: 4, binary: false, untracked: false } } };

/** A binary file has no lines to show. */
export const Binary: Story = { args: { file: { path: "assets/logo.png", status: "M", added: 0, removed: 0, binary: true, untracked: false } } };

/** Still reading its lines. */
export const Reading: Story = { parameters: mocked({ bridge: { ask: { gitRead: () => undefined } } }) };

/** A long path gives way before the counts. */
export const LongPath: Story = {
  args: { open: false, file: { ...SERVER, path: "src/components/checkout/payment/limits/very-long-component-name/RateLimitBanner.tsx", added: 1240, removed: 388 } },
};
