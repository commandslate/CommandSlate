import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, fn, userEvent, waitFor } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { MANY_WORKSPACES, SAMPLE_ICON, SIDEBAR_STATUS, sidebarStore } from "../../../../.storybook/samples/sidebar.tsx";
import type { SpaceActions } from "./SpaceHead.tsx";
import { SpaceRail, type RailSpace } from "./SpaceRail.tsx";

/** A space's menu as its head gives it, each action a no-op. */
const actions = (): SpaceActions => ({
  open: fn(),
  newThread: fn(),
  repos: [],
  newThreadOn: fn(),
  changeRoot: fn(),
  settings: fn(),
  remove: fn(),
});

/** Every space, Acme on screen: client-portal working with two things waiting, Billing with one and its own icon. */
const SPACES: RailSpace[] = MANY_WORKSPACES.map((workspace) => ({
  workspace: workspace.name === "billing" ? { ...workspace, icon: SAMPLE_ICON } : workspace,
  waiting: workspace.name === "client-portal" ? 2 : workspace.name === "billing" ? 1 : 0,
  working: workspace.name === "client-portal",
  actions: actions(),
}));
const ACME = MANY_WORKSPACES[0]!.workspaceDir;
const dirOf = (name: string) => SPACES.find((s) => s.workspace.name === name)!.workspace.workspaceDir;

const inWindow: Decorator = (Story) => (
  <div style={{ height: 520, display: "flex", background: "var(--cs-panel-list)" }}>
    <Story />
  </div>
);

/**
 * The sidebar's left edge: Threads, then every space, then New project,
 * with Settings at the foot. A click opens a space, a right-click gives its menu, a drag reorders.
 */
const meta = {
  title: "Sidebar/Space rail",
  component: SpaceRail,
  decorators: [inWindow],
  parameters: mocked({ store: sidebarStore() }),
  args: {
    spaces: SPACES,
    current: ACME,
    onOpen: fn(),
    threads: { dir: undefined, current: false, waiting: 1, working: false, onOpen: fn() },
    onReorder: fn(),
    onSettings: fn(),
    moving: null,
    refusal: null,
    onMove: fn(),
  },
  argTypes: { spaces: { table: { disable: true } } },
} satisfies Meta<typeof SpaceRail>;

export default meta;
type Story = StoryObj<typeof meta>;

const tile = (canvas: HTMLElement, name: string) => canvas.querySelector<HTMLElement>(`[data-rail-space="${name}"] button`)!;

/** Acme on screen: a click on Billing opens it, a click on Acme does nothing. */
export const Default: Story = {
  play: async ({ args, canvasElement }) => {
    await expect(tile(canvasElement, "acme")).toHaveAttribute("aria-current", "true");
    await userEvent.click(tile(canvasElement, "acme"));
    await expect(args.onOpen).not.toHaveBeenCalled();
    await userEvent.click(tile(canvasElement, "billing"));
    await expect(args.onOpen).toHaveBeenCalledWith(dirOf("billing"));
  },
};

/** Threads on screen, and no space yet. */
export const ThreadsOnly: Story = {
  args: { spaces: [], current: undefined, threads: { dir: undefined, current: true, waiting: 0, working: false, onOpen: fn() } },
};

/** + opens a box for the new project's name, with the caret in it, and Open a folder under it (link1). */
export const NewProject: Story = {
  parameters: mocked({ store: sidebarStore({ status: { ...SIDEBAR_STATUS, capabilities: [...(SIDEBAR_STATUS.capabilities ?? []), "link1"] } }) }),
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector<HTMLElement>("[data-action=new-space]")!);
    await waitFor(() => expect(document.querySelector("[data-field=project-name]")).toHaveFocus());
  },
};

/** Acme dragged under the last tile lands after it. */
export const Reorder: Story = {
  play: async ({ args, canvasElement }) => {
    const dataTransfer = new DataTransfer();
    const last = SPACES.at(-1)!.workspace;
    const from = canvasElement.querySelector('[data-rail-space="acme"]')!;
    const to = canvasElement.querySelector(`[data-rail-space="${last.name}"]`)!;
    const clientY = to.getBoundingClientRect().bottom + 2;
    fireEvent(from, new DragEvent("dragstart", { bubbles: true, dataTransfer }));
    // The rail hears the drag start on its next render, so the pointer keeps moving until it does.
    await waitFor(() => {
      fireEvent(to, new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer, clientY }));
      return expect(to).toHaveAttribute("data-drop", "after");
    });
    fireEvent(to, new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer, clientY }));
    await expect(args.onReorder).toHaveBeenCalledWith(ACME, last.workspaceDir, true);
  },
};
