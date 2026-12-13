import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { mocked, SAMPLE_STATUS } from "../../../../.storybook/mocks/index.ts";
import { deckFrame, threadStore } from "../../../../.storybook/samples/deck.tsx";
import { API_CHECKOUT, CONFLICT_TEXT, MERGE_RESOLVED, MERGE_STOPPED, REBASE_STOPPED } from "../../../../.storybook/samples/git.ts";
import { Conflicts } from "./Conflicts.tsx";

const AGENT = { workspaceDir: "/Users/sample/Developer/Workspaces/acme", threadId: "t-4f2a9" };

const handOff = (reply: { handedOff: boolean; busy: boolean; text?: string }) =>
  mocked({
    store: threadStore({ status: { ...SAMPLE_STATUS, capabilities: ["conflict1"] } }),
    bridge: { ask: { conflictsToAgent: () => ({ type: "conflictsHandedOff", ...reply }) } },
  });

/**
 * A merge, rebase, cherry-pick or revert stopped on conflicts, above the
 * changes: each conflicted file, handed to the thread's agent to resolve,
 * Continue once none is left, or Abort.
 */
const meta = {
  title: "Source Control/Conflicts",
  component: Conflicts,
  decorators: [deckFrame(420, 520)],
  args: { dir: API_CHECKOUT.path, state: MERGE_STOPPED, busy: false, onWrite: fn(async () => true), agent: AGENT },
  parameters: { layout: "centered", ...handOff({ handedOff: true, busy: false }) },
} satisfies Meta<typeof Conflicts>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A merge of main stopped on two files; handing them to the agent is the way on. */
export const Merge: Story = {};

/** A rebase, on its second of four commits. */
export const Rebase: Story = { args: { state: REBASE_STOPPED } };

/** Every file resolved: Continue finishes it. */
export const Resolved: Story = { args: { state: MERGE_RESOLVED } };

/** A write running: Abort waits. */
export const Busy: Story = { args: { busy: true } };

/** Off a thread there is no agent to hand it to: a note says how on. */
export const NoAgent: Story = { args: { agent: undefined } };

/** Handed to the agent as its next turn. */
export const HandedOff: Story = { play: clickFirst("[data-action=conflicts-to-agent]") };

/** The agent is mid-turn, so nothing went. */
export const AgentBusy: Story = { parameters: handOff({ handedOff: false, busy: true }), play: clickFirst("[data-action=conflicts-to-agent]") };

/** No agent took it: the instruction to copy. */
export const CopyInstead: Story = { parameters: handOff({ handedOff: false, busy: false, text: CONFLICT_TEXT }), play: clickFirst("[data-action=conflicts-to-agent]") };

/** Abort asks first. */
export const AbortConfirm: Story = { play: clickFirst("[data-action=abort-merge]") };

export const BothThemes: Story = { parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
