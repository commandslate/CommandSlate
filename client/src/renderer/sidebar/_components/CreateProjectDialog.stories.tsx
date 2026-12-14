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
const nameField = (box: HTMLElement) => box.querySelector<HTMLInputElement>('[data-field="project-name"]')!;

/**
 * Create project from thread: what to name it, one field filled in with the
 * automatic name, and whether the thread's files go in.
 */
const meta = {
  title: "Sidebar/CreateProjectDialog",
  component: CreateProjectDialog,
  parameters: { layout: "fullscreen", ...mocked({ store: { creatingProject: OPEN } }) },
} satisfies Meta<typeof CreateProjectDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The question, asked once, and the quick model's best name in the field, focused; no presets beside it. */
export const Named: Story = {
  play: async () => {
    const box = await dialog();
    await expect(box.textContent?.split(l10n.projectless.createTitle).length).toBe(2);
    await expect(nameField(box).value).toBe("Starlight Dodge");
    await waitFor(() => expect(document.activeElement).toBe(nameField(box)));
    await expect(box.querySelectorAll("[aria-pressed]").length).toBe(0);
    await expect(box.querySelector('[data-action="move-files"]')?.getAttribute("aria-checked")).toBe("true");
  },
};

/** Before the quick model answers: the thread's own name stands in the field. */
export const FromTheThread: Story = {
  parameters: mocked({ store: { creatingProject: { ...OPEN, name: "Build Starlight Dodge game", names: null } } }),
  play: async () => {
    const box = await dialog();
    await expect(nameField(box).value).toBe("Build Starlight Dodge game");
  },
};

/** Typing makes the name the operator's own, so a later guess leaves it; Enter creates. */
export const TypeAndEnter: Story = {
  play: async () => {
    const box = await dialog();
    await userEvent.clear(nameField(box));
    await userEvent.type(nameField(box), "Dodger");
    await waitFor(() => expect(getState().creatingProject).toMatchObject({ name: "Dodger", edited: true }));
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(getState().creatingProject).toBeNull());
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

/** An emptied name cannot be created, by the button or by Enter. */
export const NoName: Story = {
  parameters: mocked({ store: { creatingProject: { ...OPEN, name: "  " } } }),
  play: async () => {
    const box = await dialog();
    await expect(box.querySelector<HTMLButtonElement>('[data-action="create-project"]')?.disabled).toBe(true);
    nameField(box).focus();
    await userEvent.keyboard("{Enter}");
    await expect(getState().creatingProject).not.toBeNull();
  },
};
