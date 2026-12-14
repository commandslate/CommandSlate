import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { l10n } from "../../l10n.ts";
import { getState } from "../../store.ts";
import { MoveFilesDialog } from "./MoveFilesDialog.tsx";

const ASKED = { threadId: "t-game", from: "/data/workspaces/threads-home", to: "/data/workspaces/games", title: "Starlight dodge", project: "Games" };

/**
 * Asked as a thread with no project, and files of its own, leaves for a
 * project: its files move in as a git repo, or stay where they are.
 */
const meta = {
  title: "Sidebar/MoveFilesDialog",
  component: MoveFilesDialog,
  parameters: { layout: "fullscreen", ...mocked({ store: { movingFiles: ASKED } }) },
} satisfies Meta<typeof MoveFilesDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Dropped on Games: Move files is the default. */
export const IntoAProject: Story = {
  play: async () => {
    const dialog = await waitFor(() => document.querySelector('[role="dialog"]') ?? Promise.reject(new Error("no dialog")));
    await expect(dialog.textContent).toContain(l10n.projectless.filesTitle("Games"));
    await expect(dialog.textContent).toContain(l10n.projectless.filesLead("Starlight dodge", "Games"));
    await expect(document.activeElement?.getAttribute("data-action")).toBe("files-move");
  },
};

/** Cancel moves nothing and closes it. */
export const Cancelled: Story = {
  play: async () => {
    const cancel = await waitFor(() => [...document.querySelectorAll("button")].find((b) => b.textContent === l10n.cancel) ?? Promise.reject(new Error("no cancel")));
    await userEvent.click(cancel);
    await waitFor(() => expect(getState().movingFiles).toBeNull());
  },
};
