import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { THREAD, WORKSPACE } from "../../../.storybook/samples/liveWork.tsx";
import type { ChatBackgroundWork } from "../../engine/wire.ts";
import { BackgroundTasksPanel } from "./BackgroundTasks.tsx";

const ago = (seconds: number) => Date.now() - seconds * 1000;

const TESTS: ChatBackgroundWork = { id: "t-tests", kind: "command", label: "Run the engine's tests", command: "cargo test", status: "running", awaited: true, startedAt: ago(48), canStop: true, hasOutput: true };
const DEV_SERVER: ChatBackgroundWork = { id: "t-dev", kind: "command", label: "npm run dev", command: "npm run dev", status: "running", startedAt: ago(14 * 60), canStop: true, hasOutput: true };
const SCAN: ChatBackgroundWork = { id: "t-scan", kind: "command", label: "Scan a 10-minute window for UI freeze signals", status: "completed", exitCode: 0, startedAt: ago(400), endedAt: ago(375), hasOutput: true };
const TRACE: ChatBackgroundWork = { id: "t-trace", kind: "command", label: "Find the trace file from the earlier run", status: "completed", exitCode: 0, startedAt: ago(300), endedAt: ago(209), hasOutput: true };
const BUILD: ChatBackgroundWork = { id: "t-build", kind: "command", label: "npm run build", command: "npm run build", status: "failed", exitCode: 1, startedAt: ago(200), endedAt: ago(133), hasOutput: true };
const WATCH: ChatBackgroundWork = { id: "t-watch", kind: "monitor", label: "deploy log", command: "tail -f deploy.log", status: "stopped", startedAt: ago(120), endedAt: ago(100), hasOutput: false };

/**
 * The deck's Background tasks tab: what the chat ran in the background, the
 * running first and the finished under a fold. Output is answered here with
 * a test run's last lines.
 */
const meta = {
  title: "Background/BackgroundTasks",
  component: BackgroundTasksPanel,
  args: { threadId: THREAD, tasks: [TESTS, DEV_SERVER, SCAN, TRACE, BUILD, WATCH], onStop: async () => true },
  parameters: mocked({
    store: { threadId: THREAD, workspaceDir: WORKSPACE },
    bridge: {
      ask: {
        backgroundWorkOutput: ({ workId }) => ({ type: "backgroundWorkOutput", workId, output: "running 1036 tests\ntest chat_work::tests::a_run_is_watched ... ok\n", running: true, truncated: false }),
      },
    },
  }),
  // The panel fills a deck surface, so it needs one to fill.
  decorators: [
    (Story) => (
      <div style={{ height: 520, maxWidth: 420, display: "flex", flexDirection: "column", border: "1px solid var(--cs-border)", borderRadius: 8, background: "var(--cs-surface)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof BackgroundTasksPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One the agent waits on (the thread is working for it), one it left up, and what finished. */
export const List: Story = {};

/** Only finished ones, as after the turn's scripts ended. */
export const AllFinished: Story = { args: { tasks: [SCAN, TRACE, BUILD, WATCH] } };

/** A running one opened: its command and its output, read again while it runs. */
export const Opened: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector<HTMLElement>('[data-action="background-task-open"]')!);
  },
};

export const Empty: Story = { args: { tasks: [] } };
