import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent, within } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { ACME, sidebarStore } from "../../../.storybook/samples/sidebar.tsx";
import { l10n } from "../l10n.ts";
import { RemoveWorkspaceDialog } from "./RemoveWorkspaceDialog.tsx";

const confirm = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await userEvent.click(within(canvasElement).getByRole("button", { name: l10n.remove }));
};

/** Confirms taking a workspace off the list. Remove asks `removeWorkspace`; unanswered, it stays busy. */
const meta = {
  title: "Workspaces/RemoveWorkspaceDialog",
  component: RemoveWorkspaceDialog,
  parameters: { layout: "fullscreen", ...mocked({ store: sidebarStore() }) },
  args: { workspace: ACME, onClose: fn() },
} satisfies Meta<typeof RemoveWorkspaceDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const LongName: Story = { args: { workspace: { ...ACME, label: "Acme customer portal, billing and the internal admin tools" } } };

/** Confirmed, the engine not answered yet. */
export const Busy: Story = { play: confirm };

export const Refused: Story = {
  parameters: mocked({ bridge: { ask: { removeWorkspace: () => ({ ok: false, reason: "The workspace has a thread still running." }) } } }),
  play: confirm,
};
