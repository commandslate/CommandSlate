import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import {
  CHECKS_MANY,
  listed,
  PR_OPEN,
  sidebarStore,
  THREAD_CONFLICTS,
  THREAD_IDLE,
  THREAD_LONG,
  THREAD_MULTI,
  THREAD_NEEDS_YOU,
  THREAD_PINNED,
  THREAD_ROWS,
  THREAD_WORKING,
  withOverlaps,
} from "../../../../.storybook/samples/sidebar.tsx";
import { ThreadCard } from "./ThreadCard.tsx";

/** The card drawn as the hover card draws it: on the overlay surface, at its width. */
const onCard: Decorator = (Story) => (
  <div
    style={{
      width: 300,
      padding: "var(--cs-space-lg)",
      background: "var(--cs-surface-overlay)",
      border: "1px solid var(--cs-border-strong)",
      borderRadius: "var(--cs-radius-lg)",
    }}
  >
    <Story />
  </div>
);

const tuning = (model: string) => () => ({ type: "tuning" as const, provider: "claude", model, picked: true });

/** What a thread row has no room for. The model is asked for when the card opens; the engine here answers Opus. */
const meta = {
  title: "Sidebar/ThreadCard",
  component: ThreadCard,
  decorators: [onCard],
  parameters: mocked({ store: sidebarStore(), bridge: { ask: { threadTuning: tuning("opus") } } }),
  args: { thread: THREAD_WORKING, live: false },
  argTypes: { live: { control: "boolean" } },
} satisfies Meta<typeof ThreadCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One repo on its branch, its changes, the standing context and the model. */
export const Default: Story = {};

/** Working now, beside the time it has worked. */
export const Live: Story = { args: { live: true } };

/** Each repo on a branch of its own; merged, from its done ticket. */
export const TwoBranches: Story = { args: { thread: THREAD_MULTI } };

/** What the agent waits on, as its own fact. */
export const NeedsYou: Story = { args: { thread: THREAD_NEEDS_YOU, live: true } };

/** Behind its base and in conflict with it. */
export const Conflicts: Story = { args: { thread: THREAD_CONFLICTS } };

/** A long title, three repos on one long branch, and millions of tokens. */
export const LongEverything: Story = { args: { thread: THREAD_LONG } };

/** No title, no changes, no tokens. */
export const Bare: Story = { args: { thread: THREAD_IDLE } };

/** Its PR's checks, the failing first; one allowed to fail sorts with the skipped. */
export const Checks: Story = { args: { thread: THREAD_PINNED } };

/** Checks still running, beside the turn it is on. */
export const ChecksRunning: Story = { args: { live: true } };

/** More checks than the card shows: ten, then how many more. */
export const ManyChecks: Story = {
  parameters: mocked({
    store: sidebarStore({
      ...listed(THREAD_ROWS.map((r) => (r.id === THREAD_PINNED.id ? { ...r, ci: { repos: [{ repo: "acme-api", branch: "feature/matrix", checks: CHECKS_MANY, state: "failed" }], mergeRequests: [], state: "failed" } } : r))),
    }),
  }),
  args: { thread: THREAD_PINNED },
};

/** A PR/MR in each of two repos, each saying where it lands; the row says neither. */
export const Requests: Story = {
  parameters: mocked({
    store: sidebarStore({
      ...listed(
        THREAD_ROWS.map((r) =>
          r.id === THREAD_PINNED.id
            ? {
                ...r,
                ci: {
                  repos: [],
                  mergeRequests: [
                    { repo: "acme-web", merged: true, saysMergeRequest: true, number: 481, url: "https://gitlab.com/acme/acme-web/-/merge_requests/481", into: "staging" },
                    PR_OPEN,
                  ],
                },
              }
            : r,
        ),
      ),
    }),
  }),
  args: { thread: THREAD_PINNED },
};

/** Before the engine names the model: the provider's name stands in. */
/** Other open threads it meets (olap1): the conflicting one first, each a link to it with its files, and when the radar looked. */
export const Overlaps: Story = {
  parameters: mocked({
    store: sidebarStore(
      listed(
        withOverlaps(THREAD_WORKING.id, [
          { threadId: THREAD_PINNED.id, kind: "conflict", files: ["api/src/router.rs"] },
          { threadId: THREAD_LONG.id, kind: "overlap", files: ["api/src/limits.rs", "api/src/router.rs", "api/Cargo.toml", "api/src/main.rs"] },
        ]),
      ),
    ),
  }),
};

export const ModelPending: Story = { parameters: mocked({ bridge: { ask: { threadTuning: () => undefined } } }) };

export const BothThemes: Story = { parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
