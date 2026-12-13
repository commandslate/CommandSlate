import type { Meta, StoryObj } from "@storybook/react-vite";

import { STEPS } from "../../../../.storybook/fixtures/chat.ts";
import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { ToolStep } from "./ToolStep.tsx";

const openRow = clickFirst("button[aria-expanded]");

const meta = {
  title: "Chat/ToolStep",
  component: ToolStep,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { message: STEPS.shell },
  argTypes: { message: { control: "object" } },
} satisfies Meta<typeof ToolStep>;

export default meta;
type Story = StoryObj<typeof meta>;

const BROADCAST_Q = "Should broadcasts on staging go to every CSV row, or only the test recipients?";
const CHANNELS_Q = "Which channels should broadcasts use?";

/** A command: its verb, the command, how long it took; a click shows its output. */
export const Command: Story = {};

export const CommandOpen: Story = { play: openRow };

/** An edit counts its lines at the right and opens to its diff. */
export const Edit: Story = { args: { message: STEPS.edit } };

export const EditOpen: Story = { args: { message: STEPS.edit }, play: openRow };

/** A failed step: the failure mark, and its error a click away. */
export const Failed: Story = { args: { message: STEPS.shellFailed }, play: openRow };

/** Still running: no time yet, and nothing to open. */
export const Running: Story = { args: { message: STEPS.running } };

/** Every kind of step, each with its own icon. */
export const Kinds: Story = {
  parameters: { controls: { disable: true } },
  render: () => (
    <div>
      {Object.values(STEPS).map((step) => (
        <ToolStep key={step.id} message={step} />
      ))}
    </div>
  ),
};

/** An AskUserQuestion the operator answered in the chat: answered, not failed, each answer under it. */
export const Answered: Story = {
  args: {
    message: {
      ...STEPS.shell,
      id: "m-answered",
      tool: "AskUserQuestion",
      text: "Asked the operator a question",
      detail: "Which database?",
      resultIsError: false,
      operatorAnswers: [
        { question: "Which database should the sessions table live in?", answer: "Postgres" },
        { question: "Which parts change?", answer: "API; UI" },
      ],
    },
  },
};

/** The board's ask_operator, answered: each choice picked, then the free text, as the engine reads them from its JSON result. */
export const AskOperatorAnswered: Story = {
  args: {
    message: {
      ...STEPS.shell,
      id: "m-ask-operator",
      tool: "mcp__commandslate-mcp__ask_operator",
      text: "Asked the operator a question",
      detail: BROADCAST_Q,
      resultIsError: false,
      operatorAsked: [
        {
          question: BROADCAST_Q,
          multi: false,
          options: [
            { label: "Broadcasts send to every CSV row on staging", description: "Staging behaves like production." },
            { label: "Only the test recipients", description: "Everyone else in the CSV is skipped on staging." },
            { label: "Keep broadcasts off on staging" },
          ],
        },
      ],
      operatorAnswers: [
        { question: BROADCAST_Q, answer: "Broadcasts send to every CSV row on staging", kind: "choice" },
        { question: BROADCAST_Q, answer: "No just enable it, staging full features", kind: "text" },
      ],
    },
  },
};

/** A multi-select ask_operator: a tick per option picked, the rest faded. */
export const AskOperatorMultiSelect: Story = {
  args: {
    message: {
      ...STEPS.shell,
      id: "m-ask-operator-multi",
      tool: "mcp__commandslate-mcp__ask_operator",
      text: "Asked the operator a question",
      detail: CHANNELS_Q,
      resultIsError: false,
      operatorAsked: [{ question: CHANNELS_Q, multi: true, options: ["Email", "SMS", "Push", "In-app banner"].map((label) => ({ label })) }],
      operatorAnswers: ["Email", "SMS", "Push"].map((answer) => ({ question: CHANNELS_Q, answer, kind: "choice" as const })),
    },
  },
};

/** A question the operator closed without choosing: what was asked, and that nothing was picked. */
export const AskOperatorNoChoice: Story = {
  args: {
    message: {
      ...STEPS.shell,
      id: "m-ask-operator-none",
      tool: "AskUserQuestion",
      text: "Asked the operator a question",
      resultIsError: false,
      operatorAsked: [{ question: CHANNELS_Q, multi: true, options: ["Email", "SMS", "Push"].map((label) => ({ label })) }],
      operatorAnswers: [{ question: CHANNELS_Q, answer: "the operator saw this and declined to choose", kind: "dismissed" }],
    },
  },
};

/** A tagged ask_operator that timed out: how long it waited. */
export const AskOperatorTimedOut: Story = {
  args: {
    message: {
      ...STEPS.shell,
      id: "m-ask-operator-timeout",
      tool: "mcp__commandslate-mcp__ask_operator",
      text: "Asked the operator a question",
      resultIsError: false,
      operatorAsked: [{ question: "Ship 0.4.12 to the stable channel tonight?", multi: false, tag: "release", options: [{ label: "Ship it" }, { label: "Wait for Monday" }] }],
      operatorAnswers: [{ question: "Ship 0.4.12 to the stable channel tonight?", answer: "No answer within 600s.", kind: "timeout", timeoutSeconds: 600 }],
    },
  },
};

/** A target too long for the row cuts short. */
export const LongDetail: Story = {
  args: {
    message: {
      ...STEPS.shell,
      id: "m-long",
      detail: "docker compose -f docker-compose.yml -f docker-compose.staging.yml run --rm --service-ports api npm run migrate -- --to 20261127_add_session_refreshed_at",
    },
  },
};
