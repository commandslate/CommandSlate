import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";

import type { ChatMessage, ChatSetupCard } from "../../../engine/wire.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { toolCall } from "../../../../.storybook/samples/subAgents.tsx";
import { l10n } from "../../l10n.ts";
import { ChatExtrasContext, NO_EXTRAS } from "../_lib/chatExtras.ts";
import { SetupStep } from "./SetupCard.tsx";

const DIR = "/Users/sample/Workspaces/acme/acme-web";

const step = (setup: ChatSetupCard, result = "Exit code 1\nError: Cannot find module 'vitest'"): ChatMessage => ({
  ...toolCall("s1", "Bash", "npm test", { failed: true, result }),
  card: { kind: "setup", setup },
});

/**
 * A command that failed only because the checkout was not set up: the step
 * row told calmly, not counted as a failure. Resolved, a muted line; a
 * packages one the turn ended on offers Install packages.
 */
const meta = {
  title: "Chat/ToolCards/SetupStep",
  component: SetupStep,
  decorators: [
    (Story, { parameters }) => (
      <ChatExtrasContext.Provider value={{ ...NO_EXTRAS, threadId: "t-1", working: parameters.working === true }}>
        <div style={{ maxWidth: 760 }}>{Story()}</div>
      </ChatExtrasContext.Provider>
    ),
  ],
  args: { step: step({ failure: "nodeModules", subject: "vitest", directory: DIR, canInstall: true }) },
} satisfies Meta<typeof SetupStep>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Packages missing, the turn over: Install packages, which runs and says it is done. */
export const Packages: Story = {
  parameters: mocked({ bridge: { ask: { installSetupPackages: () => ({ type: "setupInstalled" }) } } }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(l10n.toolCards.setupNodeModules)).toBeVisible();
    await userEvent.click(canvas.getByText(l10n.toolCards.setupInstallPackages));
    await expect(await canvas.findByText(l10n.toolCards.setupInstallDone)).toBeVisible();
  },
};

/** The same, while the turn still runs: no action yet. */
export const PackagesWhileWorking: Story = {
  args: { step: step({ failure: "dartPackages", directory: `${DIR}-dart`, canInstall: true }) },
  parameters: { working: true },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByText(l10n.toolCards.setupInstallPackages)).toBeNull();
  },
};

/** An install that is still going. */
export const Installing: Story = {
  args: { step: step({ failure: "nodeModules", directory: `${DIR}-slow`, canInstall: true }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByText(l10n.toolCards.setupInstallPackages));
    await expect(await canvas.findByText(l10n.toolCards.setupInstalling)).toBeVisible();
  },
};

/** An install that did not finish: why, and the button again. */
export const InstallFailed: Story = {
  args: { step: step({ failure: "nodeModules", directory: `${DIR}-offline`, canInstall: true }) },
  parameters: mocked({ bridge: { ask: { installSetupPackages: () => ({ type: "setupInstalled", note: "npm install failed (exit 1)" }) } } }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByText(l10n.toolCards.setupInstallPackages));
    await expect(await canvas.findByText(l10n.toolCards.setupInstallFailed("npm install failed (exit 1)"))).toBeVisible();
  },
};

/** Fetched by a later command: a muted line naming it. */
export const ResolvedBy: Story = {
  args: { step: step({ failure: "nodeModules", directory: DIR, resolved: true, fixedBy: "npm ci" }) },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(l10n.toolCards.setupResolvedPackagesBy("npm ci"))).toBeVisible();
  },
};

/** The packages are there now. */
export const Resolved: Story = { args: { step: step({ failure: "dartPackages", directory: DIR, resolved: true }) } };

/** A missing tool. */
export const ToolMissing: Story = { args: { step: step({ failure: "toolMissing", subject: "pnpm" }, "Exit code 127\nzsh: command not found: pnpm") } };

/** A missing tool the same command later found. */
export const WorkedLater: Story = { args: { step: step({ failure: "toolMissing", subject: "pnpm", resolved: true, fixedBy: "pnpm test" }) } };

/** A Python module. */
export const PythonModule: Story = { args: { step: step({ failure: "pythonModule", subject: "requests" }, "ModuleNotFoundError: No module named 'requests'") } };

/** A port already taken. */
export const PortInUse: Story = { args: { step: step({ failure: "portInUse", subject: "3000" }, "Error: listen EADDRINUSE: address already in use :::3000") } };

/** A port already taken, unnamed. */
export const PortInUseUnnamed: Story = { args: { step: step({ failure: "portInUse" }, "address already in use") } };
