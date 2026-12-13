import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { deckFrame } from "../../../../.storybook/samples/deck.tsx";
import { CLOUDFLARE, deployLogs, VERCEL_ON, WORKER_REPO, WORKER_REPO_DIRTY, WORKER_REPO_REFUSED } from "../../../../.storybook/samples/deploy.ts";
import { LogsDialog, ProductionDialog, SecretDialog } from "./DeployDialogs.tsx";

const WORKSPACE = "/Users/sample/Developer/Workspaces/acme";

/**
 * Production's confirm, which names where it runs from and the commit it
 * ships; the project's live logs; and a secret for the project.
 */
const meta = {
  title: "Source Control/Deploy dialogs",
  component: ProductionDialog,
  decorators: [deckFrame(420, 520)],
  args: { target: CLOUDFLARE, repo: WORKER_REPO, onDeploy: fn(async () => {}), onClose: fn() },
  parameters: { layout: "centered" },
} satisfies Meta<typeof ProductionDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** From the main checkout, on main at a commit, with the steps. */
export const Production: Story = {};

/** The main checkout has uncommitted changes, which would go too. */
export const ProductionDirty: Story = { args: { repo: WORKER_REPO_DIRTY } };

/** Refused: the main checkout is on another branch. */
export const ProductionRefused: Story = { args: { repo: WORKER_REPO_REFUSED } };

/** The CLI said no: the reason stays in the dialog. */
export const ProductionFailed: Story = {
  args: { onDeploy: fn(async () => Promise.reject(new Error("The main checkout moved to 5d0a9c3 since the plan. Look again."))) },
  play: async ({ canvasElement, userEvent }) => {
    const button = canvasElement.ownerDocument.querySelector<HTMLElement>("[data-action=confirm-production]");
    if (button) await userEvent.click(button);
  },
};

/** The logs, listened to for ten seconds. */
export const Logs: StoryObj<typeof LogsDialog> = {
  render: () => <LogsDialog workspaceDir={WORKSPACE} target={CLOUDFLARE} repo={WORKER_REPO} onClose={fn()} />,
  parameters: mocked({ bridge: { ask: { deployLogs: deployLogs() } } }),
};

/** Nothing came in while listening. */
export const LogsQuiet: StoryObj<typeof LogsDialog> = {
  render: () => <LogsDialog workspaceDir={WORKSPACE} target={CLOUDFLARE} repo={WORKER_REPO} onClose={fn()} />,
  parameters: mocked({ bridge: { ask: { deployLogs: deployLogs([]) } } }),
};

/** Still listening. */
export const LogsListening: StoryObj<typeof LogsDialog> = {
  render: () => <LogsDialog workspaceDir={WORKSPACE} target={CLOUDFLARE} repo={WORKER_REPO} onClose={fn()} />,
  parameters: mocked({ bridge: { ask: {} } }),
};

/** A Worker secret: one place for it. */
export const Secret: StoryObj<typeof SecretDialog> = {
  render: () => <SecretDialog target={CLOUDFLARE} repo={WORKER_REPO} onSet={fn(async () => {})} onClose={fn()} />,
};

/** A Vercel variable: production, preview or development. */
export const SecretScoped: StoryObj<typeof SecretDialog> = {
  render: () => <SecretDialog target={VERCEL_ON} repo={VERCEL_ON.repos[0]!} onSet={fn(async () => {})} onClose={fn()} />,
};

export const BothThemes: Story = { parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
