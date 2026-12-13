import type { Meta, StoryObj } from "@storybook/react-vite";
import { fireEvent, fn } from "storybook/test";

import { deckStrip } from "../../../../.storybook/samples/deck.tsx";
import { COMMITS, LOG, logOf } from "../../../../.storybook/samples/git.ts";
import { layoutGraph, parseGraph } from "../gitGraph.ts";
import { Graph } from "./Graph.tsx";

/** Rows as Source Control lays them out from `git log`. */
const rows = (log: string) => layoutGraph(parseGraph(log));

const commit = (short: string, parents: string[], subject: string, refs?: string) => ({ short, parents, subject, author: "Sample Author", when: "1 day ago", refs });

/** Three lines of work at once: two features and a hotfix, merged back one by one. */
const BRANCHY = logOf([
  commit("a000001", ["a000002", "b000001"], "Merge branch 'feat/search'", "HEAD -> refs/heads/main, refs/remotes/origin/main"),
  commit("a000002", ["a000003", "c000001"], "Merge branch 'fix/login'"),
  commit("b000001", ["b000002"], "feat(search): highlight matches", "refs/heads/feat/search"),
  commit("c000001", ["a000004"], "fix(login): keep the return path", "refs/remotes/origin/fix/login"),
  commit("a000003", ["a000004", "d000001"], "Merge branch 'feat/export'"),
  commit("b000002", ["a000004"], "feat(search): index titles"),
  commit("d000001", ["a000004"], "feat(export): CSV of the orders", "refs/heads/feat/export"),
  commit("a000004", ["a000005"], "chore(release): 3.0.0", "tag: refs/tags/v3.0.0"),
  commit("a000005", [], "Initial commit"),
]);

const meta = {
  title: "Source Control/Graph",
  component: Graph,
  // A dock's height: the graph scrolls inside it.
  decorators: [deckStrip(420, { height: 300, display: "flex", flexDirection: "column" })],
  args: { rows: rows(LOG), more: false, onMore: fn(), onOpen: fn() },
  argTypes: {
    rows: { control: false },
    more: { control: "boolean", description: "The log may hold more than is shown: the next page loads as the end nears." },
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof Graph>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A feature branch with main merged into it: one chip a row (origin/x beside x is left to the card); hover a row for its card, on the left. */
export const Default: Story = {};

/** A straight history, one rail. */
/** A right click on a commit: show its details, copy its hash, short hash or subject. */
export const CommitMenu: Story = {
  play: ({ canvasElement }) => {
    const row = canvasElement.querySelector<HTMLElement>("[data-commit]");
    if (row) fireEvent.contextMenu(row, { clientX: row.getBoundingClientRect().left + 60, clientY: row.getBoundingClientRect().bottom });
  },
};

export const Linear: Story ={ args: { rows: rows(logOf(COMMITS.slice(5))) } };

/** Several lines of work in flight. */
export const Branchy: Story = { args: { rows: rows(BRANCHY) } };

/** More to read: the next page is asked for as the end nears. */
export const More: Story = { args: { more: true } };

/** Long subjects give way at the row's end, before the chip. */
export const LongSubjects: Story = {
  decorators: [deckStrip(320)],
  args: {
    rows: rows(
      logOf([
        commit("e000001", ["e000002"], "feat(limits): a per-key token bucket for every route the public API serves, read from config", "HEAD -> refs/heads/feature/rate-limits-with-a-long-name"),
        commit("e000002", [], "docs: explain at length how the limits are chosen and what a client should do on 429", "tag: refs/tags/v2.4.0-rc.1"),
      ]),
    ),
  },
};

/** No commits yet. */
export const Empty: Story = { args: { rows: [] } };
