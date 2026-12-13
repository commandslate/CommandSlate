import type { Meta, StoryObj } from "@storybook/react-vite";

import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { ALL_FAILED_TURN, CHECKOUTS, FAILED_TURN, THREAD, TURNS, WORKSPACE } from "../../../../.storybook/fixtures/turns.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { CARD_PRESETS } from "../_lib/turnCard.ts";
import { TurnChanges } from "./TurnChanges.tsx";

const [ONE_REPO, TWO_REPOS] = [TURNS[0]!, TURNS[1]!];

const meta = {
  title: "Chat/TurnChanges",
  component: TurnChanges,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { turn: ONE_REPO },
  argTypes: { turn: { control: "object" } },
  parameters: mocked({ store: { workspaceDir: WORKSPACE, threadId: THREAD, checkouts: CHECKOUTS } }),
} satisfies Meta<typeof TurnChanges>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A turn that changed one repo: its size, its repo's chip (which opens the diff), and the turn in Turn diffs. */
export const OneRepo: Story = {};

/** Two repos: a chip each, so each opens its own diff. */
export const TwoRepos: Story = { args: { turn: TWO_REPOS } };

/** A repo's chip, clicked: its diff window. */
export const OpenARepo: Story = { args: { turn: TWO_REPOS }, play: clickFirst('[data-action="turn-open-diff"]') };

/** View changes with two repos: one click opens the diff window, a tab for each repo. */
export const ViewChanges: Story = { args: { turn: TWO_REPOS }, play: clickFirst('[data-action="turn-view-changes"]') };

/** Laid out in Settings > Chat: everything on one line. */
export const OneLine: Story = { args: { turn: TWO_REPOS }, parameters: mocked({ store: { settings: { turnCard: { lines: CARD_PRESETS.oneLine, density: "comfortable" } } } }) };

/** The operator's own: the bar beside the figures, one button, packed tight. */
export const CustomCompact: Story = {
  args: { turn: TWO_REPOS },
  parameters: mocked({ store: { settings: { turnCard: { lines: [{ start: ["summary", "count", "bar"], end: ["changes"] }], density: "compact" } } } }),
};

/** A repo no longer on the thread: its chip stays but opens nothing, View changes is off; View turn stays. */
export const RepoGone: Story = { parameters: mocked({ store: { checkouts: [] } }) };

/** One repo git could not read across the turn: a warning chip beside the repo that was read, not left out. */
export const RepoFailed: Story = { args: { turn: FAILED_TURN } };

/** Every repo failed: the row still stands and says so. */
export const AllReposFailed: Story = { args: { turn: ALL_FAILED_TURN } };
