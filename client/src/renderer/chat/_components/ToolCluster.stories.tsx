import type { Meta, StoryObj } from "@storybook/react-vite";

import { STEPS } from "../../../../.storybook/fixtures/chat.ts";
import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { ToolCluster } from "./ToolCluster.tsx";

const ROUTINE = [STEPS.read, STEPS.readMore, STEPS.grep, STEPS.glob, STEPS.shell, STEPS.web];

const openCluster = clickFirst('[data-action="cluster"]');

const meta = {
  title: "Chat/ToolCluster",
  component: ToolCluster,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { steps: ROUTINE, live: false },
  argTypes: { live: { control: "boolean" }, steps: { control: "object" } },
} satisfies Meta<typeof ToolCluster>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A finished run as one line: what it came to, and its whole time. */
export const Default: Story = {};

/** Opened: every step, each a click from its own result. */
export const Open: Story = { play: openCluster };

/** While the turn runs: no time, and the step in progress shows under the line. */
export const Live: Story = { args: { steps: [...ROUTINE, STEPS.running], live: true } };

/** A failed step puts the failure count where the time was. */
export const WithFailure: Story = { args: { steps: [STEPS.read, STEPS.shell, STEPS.shellFailed] } };

/** Commands only: the terminal icon. */
export const CommandsOnly: Story = { args: { steps: [STEPS.shell, { ...STEPS.shell, id: "m-shell-2", detail: "npm run build" }] } };

/** Thread actions on the board: the board icon. */
export const BoardOnly: Story = { args: { steps: [STEPS.board, { ...STEPS.board, id: "m-board-2", detail: "review" }] } };

/** One step of each kind a cluster counts. */
export const Mixed: Story = { args: { steps: [STEPS.read, STEPS.grep, STEPS.shell, STEPS.board, STEPS.subAgent, STEPS.plan] } };

/** A step that never stamped its result has no time, so the run shows none. */
export const NoTimes: Story = { args: { steps: [{ ...STEPS.read, resolvedAt: undefined }, STEPS.grep] } };
