import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";

import type { ChatBackgroundWork } from "../../../engine/wire.ts";
import { THREAD, WORKSPACE } from "../../../../.storybook/samples/liveWork.tsx";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { EXPLORER, REVIEWER, subAgent, withSubAgents } from "../../../../.storybook/samples/subAgents.tsx";
import { ChatExtrasContext, NO_EXTRAS } from "../_lib/chatExtras.ts";
import { BackgroundWorkStrip } from "./BackgroundWorkStrip.tsx";

const ago = (seconds: number) => Date.now() - seconds * 1000;

const DEPLOY_LOG: ChatBackgroundWork = { id: "w-deploy", kind: "monitor", label: "deploy log", command: "tail -f deploy.log", status: "running", startedAt: ago(4 * 60), canStop: true, hasOutput: true };
const DEV_SERVER: ChatBackgroundWork = { id: "w-dev", kind: "command", label: "npm run dev", command: "npm run dev", status: "running", startedAt: ago(90), canStop: true, hasOutput: true };
const TESTS_PASSED: ChatBackgroundWork = { id: "w-tests", kind: "command", label: "cargo test", status: "completed", exitCode: 0, startedAt: ago(200), endedAt: ago(2), hasOutput: true };
const BUILD_FAILED: ChatBackgroundWork = { id: "w-build", kind: "command", label: "npm run build", status: "failed", exitCode: 1, startedAt: ago(300), endedAt: ago(20), hasOutput: true };

/** Puts [work] over the composer of thread [THREAD], off its turn. */
const withWork =
  (work: ChatBackgroundWork[]): Decorator =>
  (Story) => (
    <ChatExtrasContext.Provider value={{ ...NO_EXTRAS, threadId: THREAD, backgroundWork: work }}>
      <div style={{ width: 640 }}>
        <Story />
      </div>
    </ChatExtrasContext.Provider>
  );

/**
 * The monitors and background commands an agent started, pinned over the
 * composer: each with its time, Stop and Open output while it runs, then
 * how it ended. Output is answered here with a deploy's last lines.
 */
const meta = {
  title: "Chat/BackgroundWorkStrip",
  component: BackgroundWorkStrip,
  parameters: mocked({
    store: { threadId: THREAD, workspaceDir: WORKSPACE },
    bridge: {
      ask: {
        backgroundWorkOutput: ({ workId }) => ({ type: "backgroundWorkOutput", workId, output: "deploy: pulling image\ndeploy: 2/3 replicas ready\n", running: true, truncated: false }),
        stopBackgroundWork: () => ({ type: "ok" }),
      },
    },
  }),
} satisfies Meta<typeof BackgroundWorkStrip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One monitor running: its time, Open output and Stop. */
export const Running: Story = { decorators: [withWork([DEPLOY_LOG])] };

/** Its output opened, read again while it runs. */
export const OutputOpen: Story = {
  decorators: [withWork([DEPLOY_LOG])],
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector<HTMLElement>('[data-action="background-work-output"]')!);
  },
};

/** Two running fold into one line until opened. */
export const Several: Story = { decorators: [withWork([DEPLOY_LOG, DEV_SERVER])] };

/** The folded line opened: each with its own Stop. */
export const SeveralOpen: Story = {
  decorators: [withWork([DEPLOY_LOG, DEV_SERVER])],
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector<HTMLElement>('[data-action="background-work-expand"]')!);
  },
};

/** A good end, shown a few seconds before it goes. */
export const Finished: Story = { decorators: [withWork([TESTS_PASSED])] };

/** A failure stays, with its exit code, until dismissed. */
export const Failed: Story = { decorators: [withWork([BUILD_FAILED, DEPLOY_LOG])] };

/** The turn over and a sub-agent still at work: what it was asked and is doing, opening the Agents tab. */
export const AgentAtWork: Story = { args: { agents: [EXPLORER, REVIEWER] }, decorators: [withWork([]), withSubAgents([EXPLORER, REVIEWER])] };

const TESTER = subAgent({ id: "agent-tester", messageId: "m-task-tester", name: "general-purpose", description: "Run the limiter's tests", status: "running", startedAt: ago(200), lastActivity: "Bash cargo test" });

/** Several at work, beside a monitor. */
export const AgentsAndMonitor: Story = { args: { agents: [EXPLORER, TESTER] }, decorators: [withWork([DEPLOY_LOG]), withSubAgents([EXPLORER, TESTER])] };
