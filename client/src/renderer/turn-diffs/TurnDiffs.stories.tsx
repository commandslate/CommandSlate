import type { Meta, StoryObj } from "@storybook/react-vite";

import { clickFirst, clickInPage } from "../../../.storybook/fixtures/play.ts";
import { ALL_FAILED_TURN, CHECKOUTS, FAILED_TURN, PATCHES, THREAD, TURNS, TURNS_LIVE, WORKSPACE } from "../../../.storybook/fixtures/turns.ts";
import { mocked, type AskHandler, type MockParameters } from "../../../.storybook/mocks/index.ts";
import { viewedKey } from "../store.ts";
import type { Turn } from "./_lib/turns.ts";
import { TurnDiffs } from "./TurnDiffs.tsx";

/** The thread's turns as `threadWork` read=turns answers them; other reads stay pending. */
const turnsOf =
  (turns: Turn[]): AskHandler<"threadWork"> =>
  (body) =>
    body.read === "turns" ? { type: "threadWork", read: "turns", result: { ok: true, turns, truncated: false } } : undefined;

/** Each repo's patch for a turn, from the samples unless [patches] says otherwise. */
const patchesFrom =
  (patches: Record<string, Record<string, string>> = PATCHES, truncated = false): AskHandler<"turnPatch"> =>
  (body) => ({ type: "turnPatch", patch: patches[body.turn]?.[body.repo] ?? "", truncated });

/** A thread on the sample workspace, with [panel] picking its turn and ticks. */
const thread = (more: { turn?: string; viewed?: string[]; view?: Partial<{ split: boolean; wrap: boolean; hideWhitespace: boolean; fileList: boolean }> } = {}): MockParameters["store"] => (fresh) => ({
  workspaceDir: WORKSPACE,
  threadId: THREAD,
  checkouts: CHECKOUTS,
  turnPanels: { [THREAD]: { turn: more.turn ?? null, viewed: more.viewed ?? [] } },
  turnView: { ...fresh.turnView, split: false, wrap: true, hideWhitespace: false, fileList: false, ...more.view },
});

const meta = {
  title: "TurnDiffs/TurnDiffs",
  component: TurnDiffs,
  // The panel fills a deck surface, so it needs one to fill.
  decorators: [
    (Story) => (
      <div style={{ height: 640, maxWidth: 860, display: "flex", flexDirection: "column", border: "1px solid var(--cs-border)", borderRadius: 8, background: "var(--cs-surface)" }}>
        {Story()}
      </div>
    ),
  ],
  parameters: mocked({ store: thread(), bridge: { ask: { threadWork: turnsOf(TURNS), turnPatch: patchesFrom() } } }),
} satisfies Meta<typeof TurnDiffs>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The latest turn, where the panel opens: a wrapped long line, a file past the fold that starts closed, and a rename with no lines. Click the panel, then j, k, [, ], v and / work. */
export const Latest: Story = {};

/** A turn across two repos, each led by its name; one file already ticked as viewed. */
export const TwoRepos: Story = { parameters: mocked({ store: thread({ turn: "turn-2", viewed: [viewedKey("turn-2", "acme-api", "src/errors.ts")] }) }) };

/** The file list above the diffs. */
export const WithFileList: Story = { parameters: mocked({ store: thread({ turn: "turn-2", view: { fileList: true } }) }) };

export const SideBySide: Story = { parameters: mocked({ store: thread({ turn: "turn-2", view: { split: true } }) }) };

/** The filter, open. */
export const Filtering: Story = { parameters: mocked({ store: thread({ turn: "turn-2" }) }), play: clickFirst('[data-action="filter-files"]') };

/** Revert asks first. */
export const ConfirmRevert: Story = {
  parameters: mocked({ store: thread({ turn: "turn-2" }) }),
  play: async (context) => {
    await clickFirst('[data-action="file-tools"]')(context);
    await clickInPage('[data-action="revert-file"]')(context);
  },
};

/** One repo's patch could not be read; the other shows. */
export const RepoUnreadable: Story = {
  parameters: mocked({
    store: thread({ turn: "turn-2" }),
    bridge: { ask: { turnPatch: (body) => (body.repo === "acme-web" ? { ok: false, reason: "git could not be read" } : patchesFrom()(body)) } },
  }),
};

/** A patch past the engine's cap says it was cut. */
export const Truncated: Story = { parameters: mocked({ store: thread({ turn: "turn-2" }), bridge: { ask: { turnPatch: patchesFrom(PATCHES, true) } } }) };

/** A turn whose checkpoints differ in nothing git shows. */
export const NoChanges: Story = { parameters: mocked({ bridge: { ask: { turnPatch: patchesFrom({}) } } }) };

/** No turn of this thread changed a file. */
export const NoTurns: Story = { parameters: mocked({ bridge: { ask: { threadWork: turnsOf([]) } } }) };

/** A turn still running: its changes so far, against the working tree, marked as running. */
export const Live: Story = { parameters: mocked({ store: thread(), bridge: { ask: { threadWork: turnsOf(TURNS_LIVE) } } }) };

/** A repo the engine could not read across the turn: said, beside the repo that was read. */
export const RepoFailed: Story = { parameters: mocked({ bridge: { ask: { threadWork: turnsOf([...TURNS, FAILED_TURN]) } } }) };

/** Every repo of the turn failed: the turn is still listed and says so, rather than vanishing. */
export const AllReposFailed: Story = { parameters: mocked({ bridge: { ask: { threadWork: turnsOf([...TURNS, ALL_FAILED_TURN]) } } }) };

/** A turn picked with View turn that the list does not hold yet: it is looked for, not swapped for the latest. */
export const PickedNotListed: Story = { parameters: mocked({ store: thread({ turn: "turn-9" }) }) };

/** The turns could not be read and none were read before. */
export const TurnsUnreadable: Story = { parameters: mocked({ bridge: { ask: { threadWork: () => ({ type: "threadWork", read: "turns", result: { ok: false, code: "failed" } }) } } }) };

/** The turns not read yet: nothing, so the panel does not blink. */
export const Loading: Story = { parameters: mocked({ bridge: { ask: { threadWork: () => undefined } } }) };
