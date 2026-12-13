import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";

import type { ChatBuild } from "../../../engine/wire.ts";
import {
  BACKGROUND_BUILD,
  BUILD_FAILED,
  BUILD_PASSED,
  BUILD_RUNNING,
  BUILD_STARTING,
  BUILD_STOPPED,
  MONITOR,
  shellStep,
  THREAD,
  WORKSPACE,
  withWork,
} from "../../../../.storybook/samples/liveWork.tsx";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { BuildCard } from "./BuildCard.tsx";

const STEP = shellStep("m-build", "cargo test -p acme-api");

/** A chat on a turn in thread [THREAD], so a running build offers to stop it. */
const onTurn = mocked({ store: { threadId: THREAD, workspaceDir: WORKSPACE, chat: { threadId: THREAD, provider: "claude", live: true, working: true, more: false, messages: [STEP] } } });

const story = (build: ChatBuild, command?: string): Story => ({
  args: { step: command ? shellStep("m-build", command) : STEP, build },
  decorators: [withWork([build])],
});

/** A build, test run or check a shell step runs, live on its step. */
const meta = {
  title: "Chat/Work/BuildCard",
  component: BuildCard,
  args: { step: STEP, build: BUILD_RUNNING },
  argTypes: { step: { control: "object" }, build: { control: "object" } },
  parameters: onTurn,
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 680 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof BuildCard>;

export default meta;
type Story = StoryObj<typeof meta>;

const expand = async ({ canvasElement }: { canvasElement: HTMLElement }) => userEvent.click(canvasElement.querySelector("[aria-expanded]")!);

/** Running: laid out as a pass is, with the step it is on, a spinner by the time, and Stop this turn. */
export const Running: Story = story(BUILD_RUNNING);

/** Just started, nothing printed yet. */
export const Starting: Story = story(BUILD_STARTING, "cargo build --release");

/** Running, opened to all its output. */
export const RunningOpened: Story = { ...story(BUILD_RUNNING), play: expand };

/** Passed: one line, its output behind the chevron. */
export const Passed: Story = story(BUILD_PASSED);

/** Failed: the lines that broke it and the exit code. */
export const Failed: Story = story(BUILD_FAILED);

/** Failed, opened: every line, the breaking ones in red. */
export const FailedOpened: Story = { ...story(BUILD_FAILED), play: expand };

/** Stopped part way. */
export const Stopped: Story = story(BUILD_STOPPED, "npm run build");

/** A monitor: watching until the harness says it ended. */
export const Monitor: Story = story(MONITOR, "tail -f deploy.log");

/** Backgrounded: its output read from the file it streams into. */
export const Background: Story = story(BACKGROUND_BUILD, "npm run build");

/** Running in a chat that is not on a turn here: no stop button. */
export const NotStoppable: Story = { ...story(BUILD_RUNNING), parameters: mocked({ store: { threadId: "t-other" } }) };

const RUN: ChatBuild = { ...BUILD_RUNNING, label: "stills", runSession: "s-stills", command: "npm run stills", background: true, phase: undefined };

/** A run an agent started with slatectl (runcard1): its command, its terminal, and Stop this run, on a turn or not. */
export const Run: Story = { ...story(RUN, "slatectl run exec \"npm run stills\" --name stills"), parameters: mocked({ store: { threadId: "t-other" } }) };

/** The run, ended: its terminal still a click away. */
export const RunPassed: Story = story({ ...RUN, outcome: "succeeded", exitCode: 0, endedAt: Date.now() }, "slatectl run exec \"npm run stills\" --name stills");
