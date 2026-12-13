import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { sampleThreadWork } from "../../../.storybook/mocks/sampleBoard.ts";
import { ACME, API, MATE_REVIEWER, REVIEWER_CHAT, SIDEBAR_STATUS, sidebarStore, WEB } from "../../../.storybook/samples/sidebar.tsx";
import { AGENT_READ, FINISHED_RUN, REVIEW_RUN, workflowStep } from "../../../.storybook/samples/workflows.ts";
import type { Checkout, TeammateChatReply } from "../../engine/wire.ts";
import type { Layout } from "../deck/_lib/layout.ts";
import { TeamPanel } from "./TeamPanel.tsx";

/** The centre panel at a window's size, flush to its edges as on the board. */
const inWindow: Decorator = (Story) => (
  <div style={{ height: "100vh", minHeight: 640, display: "flex" }}>
    <Story />
  </div>
);

/** A step as the teammate's chat carries it: the phone's projection, with no tool named. */
const phoneStep = (run: typeof REVIEW_RUN) => {
  const { tool: _tool, ...step } = workflowStep(run);
  return step;
};

/** Ada's chat after she launched two workflows: one finished, one reviewing. */
const WITH_RUNS: TeammateChatReply = {
  ...REVIEWER_CHAT,
  working: true,
  messages: [...REVIEWER_CHAT.messages, phoneStep(FINISHED_RUN), phoneStep(REVIEW_RUN)],
  workflowRuns: [FINISHED_RUN, REVIEW_RUN],
};

const STATUS = { ...SIDEBAR_STATUS, capabilities: [...SIDEBAR_STATUS.capabilities, "wf1", "wf2", "work3"] };

/** The teammate's deck on its Workflows. */
const WORKFLOWS: Layout = { kind: "group", id: "g-team", tabs: ["workflows"], active: "workflows" };

/** What its Explorer browses: its scratch folder (no git repo), then the workspace's repos. */
const SCRATCH = `${ACME.workspaceDir}/team/${MATE_REVIEWER.id}/scratch`;
const checkout = (folder: string): Checkout => ({ folder, path: folder, worktree: false, branch: "main", upstream: true, ahead: 0, behind: 0, changed: 0 });
const FOLDERS: Checkout[] = [{ folder: SCRATCH, path: SCRATCH, worktree: false, error: "not a git work tree" }, checkout(API), checkout(WEB)];

/**
 * The Team page with the open teammate's deck: a thread's deck, kept per
 * teammate, holding its Explorer (its scratch folder and repos), its own
 * Browser, and its Workflows once its chat has a run. A run's card in the
 * chat shows the run there; the deck's hide shuts it, and the title bar
 * offers it back. Stop and an agent's drill-in ask the engine for the
 * teammate's chat.
 */
const meta = {
  title: "Team/TeamPanel",
  component: TeamPanel,
  decorators: [inWindow],
  parameters: {
    layout: "fullscreen",
    ...mocked({
      store: sidebarStore({ view: "team", teammateId: MATE_REVIEWER.id, teammateChat: WITH_RUNS, teammateCheckouts: FOLDERS, deck: WORKFLOWS, deckHidden: false, deckMax: false, status: STATUS }),
      bridge: {
        ask: {
          workflowAgent: (body) => ({ ...AGENT_READ, runId: body.runId, agentId: body.agentId }),
          stopWorkflow: () => ({ type: "ok" }),
          threadWork: sampleThreadWork,
        },
      },
    }),
  },
} satisfies Meta<typeof TeamPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The deck open on the teammate's runs, the working one first. */
export const DeckOpen: Story = {};

/** A run asked for from its card: the deck scrolled to it, its phases open. */
export const RunFocused: Story = {
  parameters: mocked({
    store: { workflowsFocus: { [`teammate:${MATE_REVIEWER.id}`]: { runId: REVIEW_RUN.id, reveal: 1, open: [`${REVIEW_RUN.id}\nVerify`] } } },
  }),
};

/** An agent of the teammate's run drilled into. */
export const AgentOpen: Story = {
  parameters: mocked({ store: { workflowsFocus: { [`teammate:${MATE_REVIEWER.id}`]: { runId: REVIEW_RUN.id, agentId: "a2", reveal: 0, open: [] } } } }),
};

/** The deck at a width of this teammate's own, apart from the thread deck's. */
export const OwnWidth: Story = {
  parameters: mocked({ store: { teammateWidths: { [`${ACME.workspaceDir}\n${MATE_REVIEWER.id}`]: 720 } } }),
};

/** Its Explorer in front with the Browser beside it: its scratch folder first, then the repos it may read. */
export const Explorer: Story = {
  parameters: mocked({ store: { deck: { kind: "group", id: "g-team", tabs: ["files", "browser", "workflows"], active: "files" } } }),
};

/** The deck maximized: it takes the chat's room, and its restore button puts the chat back. */
export const Maximized: Story = { parameters: mocked({ store: { deckMax: true } }) };

/** The deck shut: the chat alone, with the show button in the title bar. */
export const DeckShut: Story = { parameters: mocked({ store: { deckHidden: true } }) };

/** No runs and no deck yet: the show button opens it on the Explorer, and the add menu offers no Workflows. */
export const NoRuns: Story = { parameters: mocked({ store: { teammateChat: REVIEWER_CHAT, deck: null } }) };
