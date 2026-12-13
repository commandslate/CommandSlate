import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useMemo, useState } from "react";
import { expect, userEvent } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { ago, message, toolCall } from "../../../../.storybook/samples/subAgents.tsx";
import type { ChatMessage } from "../../../engine/wire.ts";
import { CARDS, CHANGES, CHANGES_FAILED, CHANGES_LIVE, CHECKOUTS, COMPACTION, ERROR_TURNS, FAILED_STEP_TURN, FINISHED_TURN, LIVE_TURN, REVIEW_TURN, RUNNING_STEP_TURN, SWITCHED_TURN, TURNS } from "../../../../.storybook/samples/chatTimeline.ts";
import { hubStore } from "../../../../.storybook/samples/hub.tsx";
import { EXPLORER, QUIET, REVIEWER, withSubAgents } from "../../../../.storybook/samples/subAgents.tsx";
import { l10n } from "../../l10n.ts";
import { TOOL_STEPS } from "../../lib/settings.ts";
import { Timeline } from "./Timeline.tsx";

const meta = {
  title: "Chat/Timeline",
  component: Timeline,
  args: {
    chatKey: "story-timeline",
    messages: FINISHED_TURN,
    working: false,
    more: false,
    empty: l10n.noMessages,
    steps: "collapsed",
    turns: TURNS,
  },
  argTypes: {
    messages: { control: "object" },
    cards: { control: "object" },
    changes: { control: "object" },
    turns: { control: "object" },
    working: { control: "boolean" },
    more: { control: "boolean" },
    steps: { control: "select", options: TOOL_STEPS },
    awaitingApproval: { control: "boolean" },
    turnOutputTokens: { control: { type: "number", min: 0 } },
  },
  parameters: { layout: "fullscreen", ...mocked({ store: hubStore({ checkouts: CHECKOUTS }) }) },
  // The timeline fills the chat it sits in and scrolls inside it.
  decorators: [
    (Story) => (
      <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--cs-frame)" }}>
        <Story />
      </div>
    ),
    withSubAgents([EXPLORER, QUIET, REVIEWER]),
  ],
} satisfies Meta<typeof Timeline>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A finished turn: its steps folded behind one row above the reply, and the turn's last line. */
export const FinishedTurn: Story = {};

/** The fold opened: every step, the reads and searches behind their own row. */
export const FoldOpened: Story = {
  play: async ({ canvasElement }) => {
    const fold = canvasElement.querySelector('[data-action="turn-fold"]');
    if (fold) await userEvent.click(fold);
  },
};

/** Steps unfolded, as Settings > Chat > Tool steps: Expanded shows them. */
export const Unfolded: Story = { args: { steps: "expanded" } };

/** Hide successful: the test run that failed stays in sight, and each run's row counts the steps left out. */
export const HideSuccessful: Story = { args: { steps: "hideSuccessful", messages: FAILED_STEP_TURN, turns: [] } };

/** Its count row opened: every step again, the failed one where it happened. */
export const HideSuccessfulOpened: Story = {
  args: HideSuccessful.args,
  play: async ({ canvasElement }) => {
    const row = [...canvasElement.querySelectorAll('[data-action="turn-fold"]')].at(-1);
    if (row) await userEvent.click(row);
  },
};

/** Hide successful on a live turn: the step still running shows under the count of those that finished. */
export const HideSuccessfulWorking: Story = { args: { steps: "hideSuccessful", messages: [...FAILED_STEP_TURN, ...RUNNING_STEP_TURN], working: true, turns: [] } };

/** Quiet: each turn is what was asked and the final reply. */
export const Quiet: Story = { args: { steps: "quiet", messages: [...FINISHED_TURN, ...FAILED_STEP_TURN] } };

/** Quiet on a live turn: only the step still running shows. */
export const QuietWorking: Story = { args: { steps: "quiet", messages: [...FAILED_STEP_TURN, ...RUNNING_STEP_TURN], working: true, turns: [] } };

/** Quiet keeps a fatal error and a stopped turn in sight. */
export const QuietErrors: Story = { args: { steps: "quiet", messages: ERROR_TURNS, turns: [] } };

/** The live turn: two sub-agents at work in one group card, and the turn's running clock. */
/** Collapsed, a command still running: it stays out of the fold as its own step, the fold counts the steps before it, and the line under it names the command with no tokens. */
export const CommandRunning: Story = { args: { messages: [...FINISHED_TURN, ...RUNNING_STEP_TURN], working: true, turnOutputTokens: 1_700 } };

export const Working: Story = { args: { messages: [...FINISHED_TURN, ...LIVE_TURN], working: true, turnOutputTokens: 340 } };

/** Waiting on the operator to allow a tool use. */
export const AwaitingApproval: Story = { args: { ...Working.args, awaitingApproval: true } };

/** One settled sub-agent's card in its turn. */
export const WithSubAgent: Story = { args: { messages: REVIEW_TURN } };

/** A turn that changed files leaves a row with the ways into its diff. */
export const WithChanges: Story = { args: { changes: CHANGES } };

/** A turn running with files changed: only the ended turn has a row; the running one is in Turn diffs. */
export const WorkingWithChanges: Story = { args: { ...Working.args, changes: CHANGES_LIVE } };

/** A turn git could not read leaves a row that says so. */
export const ChangesUnreadable: Story = { args: { changes: CHANGES_FAILED } };

/** A command card where it was made, between the turns. */
export const WithCard: Story = { args: { messages: [...FINISHED_TURN, ...REVIEW_TURN], cards: CARDS } };

/** The model and reasoning level were changed between the turns: the second says what it went out on. */
export const ModelSwitched: Story = {
  args: { messages: [...FINISHED_TURN, ...SWITCHED_TURN] },
  play: async ({ canvasElement }) => {
    const marker = canvasElement.querySelector('[data-message="model-switch"]');
    await expect(marker).toHaveTextContent(l10n.modelSwitch.both("Sonnet", l10n.efforts.high));
    // Under the message that opened the turn, above the agent's work.
    const opener = [...canvasElement.querySelectorAll('[data-message="user"]')].at(-1)!;
    await expect(marker?.compareDocumentPosition(opener)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
  },
};

/** The CLI's compaction card between two turns. */
export const Compaction: Story = { args: { messages: [...FINISHED_TURN, COMPACTION, ...REVIEW_TURN] } };

/** A fatal error, and a turn the operator stopped. */
export const Errors: Story = { args: { messages: ERROR_TURNS, turns: [] } };

/** Older messages the engine left out. */
export const MoreAbove: Story = { args: { more: true } };

/** No messages yet. */
export const Empty: Story = { args: { messages: [], turns: [] } };

/** A new chat whose first turn is under way. */
export const FirstTurnStarting: Story = { args: { messages: LIVE_TURN.slice(0, 1), working: true, turns: [] } };

/** A live turn as the engine pushes it: reasoning, commands, a failure, a question, two sub-agents, words. */
function replay(): ChatMessage[][] {
  const snaps: ChatMessage[][] = [];
  let messages: ChatMessage[] = [...FINISHED_TURN, message({ id: "r-u", kind: "user", at: ago(30), text: "Fix the failing test, then tell me what it was." })];
  let n = 0;
  const push = (m: ChatMessage) => ((messages = [...messages, m]), snaps.push(messages), m);
  const update = (id: string, more: Partial<ChatMessage>) => ((messages = messages.map((m) => (m.id === id ? { ...m, ...more } : m))), snaps.push(messages));
  const run = (tool: string, detail: string, after: Partial<ChatMessage> = {}) => {
    const step = push(toolCall(`r-t${++n}`, tool, detail, { at: ago(29 - n), running: true }));
    return () => update(step.id, { resolvedAt: Date.now(), result: "", ...after });
  };
  snaps.push(messages);
  push(message({ id: "r-th1", kind: "thinking", at: ago(29), text: "Where" }));
  update("r-th1", { text: "Where does the suite fail? Start with the test output." });
  run("Read", "package.json")();
  run("Bash", "npm test", { resultIsError: true, result: "1 failing" })();
  push(message({ id: "r-a1", kind: "assistant", at: ago(20), text: "One test" }));
  update("r-a1", { text: "One test fails in `limits.test.ts`. Asking which limit is right." });
  run("mcp__commandslate-mcp__ask_operator", "Which limit is right: 50 or 100?")();
  const a = run("Task", "Check acme-web's limits");
  const b = run("Task", "Check acme-mobile's limits");
  a();
  b();
  push(message({ id: "r-th2", kind: "thinking", at: ago(10), text: "Both say 100." }));
  run("Edit", "src/limits.ts")();
  run("Bash", "npm test")();
  push(message({ id: "r-a2", kind: "assistant", at: ago(2), text: "Fixed" }));
  update("r-a2", { text: "Fixed: the limit was 50 in one place and 100 in the other. The suite passes." });
  return snaps;
}

/** Replays [replay] a push every 0.9s, then holds the finished turn; pick the mode in the controls. Nothing shown goes. */
function Replaying(props: Parameters<typeof Timeline>[0]) {
  const snaps = useMemo(replay, []);
  const [at, setAt] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setAt((i) => (i >= snaps.length + 4 ? 0 : i + 1)), 900);
    return () => clearInterval(t);
  }, [snaps]);
  const working = at < snaps.length;
  return <Timeline {...props} chatKey={`replay-${props.steps}`} messages={snaps[Math.min(at, snaps.length - 1)]!} working={working} turns={[]} turnOutputTokens={at * 120} />;
}

export const LiveReplay: Story = { render: (args) => <Replaying {...args} /> };
export const LiveReplayHideSuccessful: Story = { args: { steps: "hideSuccessful" }, render: (args) => <Replaying {...args} /> };
export const LiveReplayQuiet: Story = { args: { steps: "quiet" }, render: (args) => <Replaying {...args} /> };
export const LiveReplayExpanded: Story = { args: { steps: "expanded" }, render: (args) => <Replaying {...args} /> };
