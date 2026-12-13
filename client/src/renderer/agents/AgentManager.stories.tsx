import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent, within } from "storybook/test";

import { mocked, type BridgeMock } from "../../../.storybook/mocks/index.ts";
import { SAMPLE_WORKSPACE, SETTINGS_STATUS } from "../../../.storybook/mocks/settingsEngine.tsx";
import { l10n } from "../l10n.ts";
import type { AgentListing, ClaudeAgent } from "../mcp/_lib/mcp.ts";
import { AgentManager } from "./AgentManager.tsx";

const a = l10n.agents;

const PROJECTS = [
  { path: "/Users/sample/Workspaces/acme/acme-api", leaf: "acme-api" },
  { path: "/Users/sample/Workspaces/acme/acme-web", leaf: "acme-web" },
];

const AGENTS: ClaudeAgent[] = [
  { name: "code-reviewer", description: "Reviews diffs for correctness and edge cases. Use after writing or changing code.", model: "sonnet", folder: PROJECTS[0]!.path },
  { name: "test-writer", description: "Writes focused tests for new behaviour.", model: null, folder: PROJECTS[0]!.path },
  { name: "release-notes", description: "", model: "haiku", folder: PROJECTS[1]!.path },
];

const MODELS = ["opus", "sonnet", "haiku"];

/** The workspace's agents as the engine keeps them; every list starts again from [agents]. */
function agentAsks(agents: ClaudeAgent[] = AGENTS, projects = PROJECTS): NonNullable<BridgeMock["ask"]> {
  let kept = agents;
  const reply = (extra: Partial<AgentListing> = {}) => ({ type: "claudeAgents" as const, agents: kept, projects, models: MODELS, ...extra });
  return {
    claudeAgents: () => {
      kept = [...agents];
      return reply();
    },
    createClaudeAgent: (body) => {
      kept = [...kept, { name: body.name, description: body.description, model: body.model ?? null, folder: body.folder }];
      return reply({ createdAgentsDir: false });
    },
  };
}

const openForm = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await userEvent.click(await within(canvasElement).findByRole("button", { name: a.create }));
};

/** Fills the form with [name], a description and a prompt, so Create is live. */
const fill = (name: string) => async (context: { canvasElement: HTMLElement }) => {
  await openForm(context);
  const canvas = within(context.canvasElement);
  await userEvent.type(canvas.getByPlaceholderText("code-reviewer"), name);
  await userEvent.type(canvas.getByPlaceholderText(a.whenPlaceholder), "Checks a migration before it runs.");
  await userEvent.type(canvas.getByPlaceholderText(a.promptPlaceholder), "You read database migrations and say what could go wrong.");
};

const meta = {
  title: "Agents/AgentManager",
  component: AgentManager,
  args: { onClose: fn() },
  parameters: {
    layout: "fullscreen",
    ...mocked({ store: { status: SETTINGS_STATUS, workspaceDir: SAMPLE_WORKSPACE }, bridge: { ask: agentAsks() } }),
  },
} satisfies Meta<typeof AgentManager>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Three agents with their models; one inherits and one has no description. */
export const Agents: Story = {};

/** No agents yet. */
export const Empty: Story = { parameters: mocked({ bridge: { ask: agentAsks([]) } }) };

/** A workspace with no folders to keep an agent in: Create is inert. */
export const NoProjects: Story = { parameters: mocked({ bridge: { ask: agentAsks([], []) } }) };

/** Waiting for the engine's list. */
export const Loading: Story = { parameters: mocked({ bridge: { ask: { claudeAgents: () => undefined } } }) };

/** The list could not be read. */
export const LoadFailed: Story = { parameters: mocked({ bridge: { ask: { claudeAgents: () => ({ ok: false, reason: "The agents folder could not be read." }) } } }) };

/** The Create agent form, empty: Create waits. */
export const CreateForm: Story = { play: openForm };

/** The form filled in: Create is live, and creating lists the new agent. */
export const CreateFilled: Story = { play: fill("migration-checker") };

/** A name that breaks the shape is refused under the form. */
export const BadName: Story = {
  play: async (context) => {
    await openForm(context);
    await userEvent.type(within(context.canvasElement).getByPlaceholderText("code-reviewer"), "Code Reviewer");
  },
};

/** A name already taken in that project. */
export const NameTaken: Story = {
  play: async (context) => {
    await openForm(context);
    await userEvent.type(within(context.canvasElement).getByPlaceholderText("code-reviewer"), "code-reviewer");
  },
};

/** The engine refused the create. */
export const CreateRefused: Story = {
  parameters: mocked({ bridge: { ask: { createClaudeAgent: () => ({ ok: false, reason: "The agents folder is read-only." }) } } }),
  play: async (context) => {
    await fill("migration-checker")(context);
    await userEvent.click(within(context.canvasElement).getByRole("button", { name: a.createButton }));
  },
};
