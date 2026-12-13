import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import type { ToolApproval } from "../../../engine/wire.ts";
import { Approval } from "./Approval.tsx";

const COMMAND: ToolApproval = {
  requestId: "rq-bash",
  tool: "Bash",
  input: { command: "npm run migrate -- --dry-run", description: "Check the limits migration applies cleanly" },
  canRemember: true,
};

const MCP_TOOL: ToolApproval = {
  requestId: "rq-mcp",
  tool: "mcp__github__create_pull_request",
  input: { owner: "acme", repo: "acme-api", title: "Key the rate limiter on the account", head: "fix/limits", base: "main" },
  canRemember: true,
};

const EDIT: ToolApproval = {
  requestId: "rq-edit",
  tool: "Edit",
  input: { file_path: "/Users/sample/Developer/Workspaces/acme/acme-api/src/api/limits.ts", old_string: "request.ip", new_string: "request.account" },
  reason: "Edits outside the thread's worktree need approval",
  canRemember: false,
};

const LONG: ToolApproval = {
  requestId: "rq-long",
  tool: "Bash",
  input: {
    command:
      "for service in api web mobile worker billing notifications; do (cd services/$service && npm ci && npm run build && npm test -- --coverage --reporters=default --reporters=jest-junit) || exit 1; done && node scripts/collect-coverage.js --out coverage/summary.json",
    description: "Build and test every service, then gather the coverage into one report so the rate-limit change can be checked across all of them",
  },
  canRemember: true,
};

const meta = {
  title: "Chat/Approval",
  component: Approval,
  args: { waiting: [COMMAND], onAnswer: fn(async () => {}) },
  argTypes: { waiting: { control: "object" } },
} satisfies Meta<typeof Approval>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A shell command, shown as the command with its purpose above it. */
export const Command: Story = {};

/** An MCP tool: named as the server's tool, its input laid out as JSON. */
export const McpTool: Story = { args: { waiting: [MCP_TOOL] } };

/** The harness says why it asks, and the tool cannot be allowed for good. */
export const WithReasonNoRemember: Story = { args: { waiting: [EDIT] } };

/** The oldest shows; the others are counted beside the title. */
export const SeveralWaiting: Story = { args: { waiting: [COMMAND, MCP_TOOL, EDIT] } };

export const LongCommand: Story = { args: { waiting: [LONG] } };

/** While the answer is on its way every button holds. */
export const Answering: Story = {
  args: { onAnswer: fn(() => new Promise<void>(() => {})) },
  play: async ({ canvasElement, args }) => {
    const allow = canvasElement.querySelector<HTMLButtonElement>('[data-action="allow"]')!;
    await userEvent.click(allow);
    await expect(args.onAnswer).toHaveBeenCalledWith("rq-bash", { allow: true });
    await expect(allow).toBeDisabled();
  },
};

/** A bot's approval on Ask each time: a Yes / No dialog that names it. Escape is a no. */
export const AsDialog: Story = {
  args: { waiting: [MCP_TOOL, EDIT], dialog: { asker: "Bob" } },
  play: async ({ args }) => {
    const body = within(document.body);
    await expect(await body.findByText("Bob is waiting for your answer.")).toBeInTheDocument();
    await userEvent.click(body.getByRole("button", { name: "Yes" }));
    await expect(args.onAnswer).toHaveBeenCalledWith(MCP_TOOL.requestId, { allow: true });
  },
};

/** Nothing waiting: nothing drawn. */
export const NoneWaiting: Story = {
  args: { waiting: [] },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole("region")).toBeNull();
  },
};
