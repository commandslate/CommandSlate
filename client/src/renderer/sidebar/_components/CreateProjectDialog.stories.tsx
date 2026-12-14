import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { l10n } from "../../l10n.ts";
import { getState } from "../../store.ts";
import { CreateProjectDialog } from "./CreateProjectDialog.tsx";

const OPEN = {
  threadId: "t-game",
  from: "/data/workspaces/threads-home",
  title: "Build Starlight Dodge game",
  name: "Starlight Dodge",
  edited: false,
  names: ["Starlight Dodge", "Comet Run", "Night Sky Dodger"],
  files: true,
};

const dialog = () => waitFor(() => document.querySelector<HTMLElement>('[role="dialog"]') ?? Promise.reject(new Error("no dialog")));

/**
 * Create project from thread: the name the quick model thought of, editable,
 * its other names as chips, and whether the thread's files go in.
 */
const meta = {
  title: "Sidebar/CreateProjectDialog",
  component: CreateProjectDialog,
  parameters: { layout: "fullscreen", ...mocked({ store: { creatingProject: OPEN } }) },
} satisfies Meta<typeof CreateProjectDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Named and ready: the best name fills the field, the others are a click away. */
export const Suggested: Story = {
  play: async () => {
    const box = await dialog();
    await expect(box.textContent).toContain(l10n.projectless.createTitle);
    await expect(box.querySelector<HTMLInputElement>('[data-field="project-name"]')?.value).toBe("Starlight Dodge");
    await expect(box.querySelectorAll('[data-action="pick-project-name"]').length).toBe(3);
    await expect(box.querySelector('[data-action="move-files"]')?.getAttribute("aria-checked")).toBe("true");
  },
};

/** Still thinking: the name from the thread stands while names are asked for. */
export const Thinking: Story = {
  parameters: mocked({ store: { creatingProject: { ...OPEN, name: "Build Starlight Dodge game", names: null } } }),
  play: async () => {
    const box = await dialog();
    await expect(box.textContent).toContain(l10n.projectless.createSuggesting);
  },
};

/** A chip picks its name, and typing marks the name as the operator's own. */
export const PickAndType: Story = {
  play: async () => {
    const box = await dialog();
    const chip = [...box.querySelectorAll<HTMLElement>('[data-action="pick-project-name"]')].find((b) => b.textContent === "Comet Run")!;
    await userEvent.click(chip);
    await waitFor(() => expect(getState().creatingProject?.name).toBe("Comet Run"));
    const field = box.querySelector<HTMLInputElement>('[data-field="project-name"]')!;
    await userEvent.clear(field);
    await userEvent.type(field, "Dodger");
    await waitFor(() => expect(getState().creatingProject).toMatchObject({ name: "Dodger", edited: true }));
  },
};

/** No files of its own: nothing to ask about them. */
export const NothingToMove: Story = {
  parameters: mocked({ store: { creatingProject: { ...OPEN, files: null } } }),
  play: async () => {
    const box = await dialog();
    await expect(box.querySelector('[data-action="move-files"]')).toBeNull();
  },
};

/** An emptied name cannot be created. */
export const NoName: Story = {
  parameters: mocked({ store: { creatingProject: { ...OPEN, name: "  " } } }),
  play: async () => {
    const box = await dialog();
    await expect(box.querySelector<HTMLButtonElement>('[data-action="create-project"]')?.disabled).toBe(true);
  },
};
