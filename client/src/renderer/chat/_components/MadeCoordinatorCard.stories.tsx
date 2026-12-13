import type { Meta, StoryObj } from "@storybook/react-vite";

import { message } from "../../../../.storybook/fixtures/chat.ts";
import { MadeCoordinatorCard } from "./MadeCoordinatorCard.tsx";

const SENT = [
  "## You coordinate sub-threads",
  "",
  "The operator made this thread (t-4f2a9c) a COORDINATOR: split the request into pieces that can run side by side, run each piece as a sub-thread nested under this one, and see them through until the group is ready to land as one.",
  "",
  "SUB-THREADS, NEVER SUB-AGENTS. A piece of the work is a sub-thread started with `slatectl thread start` (step 3), never a sub-agent of your own (Task, Agent, spawn_agent, spawn_subagent) or a workflow.",
  "",
  "1. Plan. …",
  "",
  "---",
  "",
  "The operator has just made this thread a coordinator, while you were working: the section above holds from now on, beside your briefing. Run the work as sub-threads, never sub-agents. If you started sub-agents or a workflow for it, stop them, start their pieces as sub-threads, and end your turn once those are started.",
].join("\n");

/**
 * Where the operator made a working thread a coordinator: the instructions
 * the engine sent into the agent's turn, folded to one line.
 */
const meta = {
  title: "Chat/MadeCoordinatorCard",
  component: MadeCoordinatorCard,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { message: message("relay", SENT, { madeCoordinator: { threadId: "t-4f2a9c" } }) },
} satisfies Meta<typeof MadeCoordinatorCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** As it lands in the chat: one line, the instructions behind the chevron. */
export const Folded: Story = {};
