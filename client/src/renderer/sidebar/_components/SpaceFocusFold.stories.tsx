import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { inThreadList, MANY_WORKSPACES, sidebarStore } from "../../../../.storybook/samples/sidebar.tsx";
import type { SpaceActions } from "./SpaceHead.tsx";
import { SpaceFocusFold, type HiddenSpace } from "./SpaceFocusFold.tsx";

/** A space's menu as its head gives it, each action a no-op. */
const actions = (): SpaceActions => ({
  open: fn(),
  only: { on: false, run: fn() },
  newThread: fn(),
  repos: [],
  newThreadOn: fn(),
  changeRoot: fn(),
  settings: fn(),
  remove: fn(),
});

/** Every space but Acme, the one in focus: client-portal working with two things waiting, Billing with one. */
const HIDDEN: HiddenSpace[] = MANY_WORKSPACES.slice(1).map((workspace) => ({
  workspace,
  waiting: workspace.name === "client-portal" ? 2 : workspace.name === "billing" ? 1 : 0,
  working: workspace.name === "client-portal",
  actions: actions(),
}));

/**
 * Space focus's fold, just under the Archive while "Only this space" holds.
 * Its bar counts the hidden spaces and what waits on you in them; open, each
 * is a compact row that a click focuses and a right-click gives its menu.
 * Leave space focus, on the bar's hover and under the rows, ends it.
 */
const meta = {
  title: "Sidebar/Space focus fold",
  component: SpaceFocusFold,
  decorators: [inThreadList],
  parameters: mocked({ store: sidebarStore() }),
  args: { spaces: HIDDEN, open: false, onToggle: fn(), onFocus: fn(), onLeave: fn() },
  argTypes: { spaces: { table: { disable: true } } },
} satisfies Meta<typeof SpaceFocusFold>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Folded, as it starts: "6 other projects" and the 3 things waiting in them. */
export const Folded: Story = {
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-action="space-focus-fold"]')?.textContent).toContain("6 other projects");
    await expect(canvasElement.querySelector("[data-space-focus-waiting]")?.textContent).toBe("3");
  },
};

/** Nothing waits in the other spaces: the bar counts them instead. */
export const NothingWaiting: Story = { args: { spaces: HIDDEN.map((s) => ({ ...s, waiting: 0 })) } };

/** Open: the hidden spaces as compact rows; a click on one focuses it. */
export const Open: Story = {
  args: { open: true },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(canvasElement.querySelector<HTMLElement>('[data-hidden-space="billing"]')!);
    await expect(args.onFocus).toHaveBeenCalledWith(HIDDEN.find((s) => s.workspace.name === "billing")!.workspace.workspaceDir);
    await userEvent.click(canvasElement.querySelector<HTMLElement>('[data-list="hidden-spaces"] ~ [data-action="leave-space-focus"]')!);
    await expect(args.onLeave).toHaveBeenCalled();
  },
};

/** One other space, as two spaces leave it. */
export const OneOther: Story = { args: { spaces: HIDDEN.slice(1, 2), open: true } };
