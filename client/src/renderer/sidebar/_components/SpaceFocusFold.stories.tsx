import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { inThreadList, MANY_WORKSPACES, sidebarStore } from "../../../../.storybook/samples/sidebar.tsx";
import type { SpaceActions } from "./SpaceHead.tsx";
import { SpaceFocusFold, type FocusSpace } from "./SpaceFocusFold.tsx";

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

/** Every space, Acme in focus: client-portal working with two things waiting, Billing with one. */
const SPACES: FocusSpace[] = MANY_WORKSPACES.map((workspace) => ({
  workspace,
  waiting: workspace.name === "client-portal" ? 2 : workspace.name === "billing" ? 1 : 0,
  working: workspace.name === "client-portal",
  actions: actions(),
}));
const ACME = MANY_WORKSPACES[0]!.workspaceDir;

/**
 * Space focus's strip, just under the Archive while "Only this space" holds:
 * every space as a chip, the focused one marked. A click on another focuses
 * it, a right-click gives its menu; the button at the end leaves space focus.
 */
const meta = {
  title: "Sidebar/Space focus strip",
  component: SpaceFocusFold,
  decorators: [inThreadList],
  parameters: mocked({ store: sidebarStore() }),
  args: { spaces: SPACES, focus: ACME, onFocus: fn(), onLeave: fn() },
  argTypes: { spaces: { table: { disable: true } } },
} satisfies Meta<typeof SpaceFocusFold>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Acme focused; a click on Billing focuses it, a click on Acme does nothing, and the end button leaves. */
export const Strip: Story = {
  play: async ({ args, canvasElement }) => {
    await expect(canvasElement.querySelector("[aria-current]")?.getAttribute("data-focus-space")).toBe("acme");
    await userEvent.click(canvasElement.querySelector<HTMLElement>('[data-focus-space="acme"]')!);
    await expect(args.onFocus).not.toHaveBeenCalled();
    await userEvent.click(canvasElement.querySelector<HTMLElement>('[data-focus-space="billing"]')!);
    await expect(args.onFocus).toHaveBeenCalledWith(SPACES.find((s) => s.workspace.name === "billing")!.workspace.workspaceDir);
    await userEvent.click(canvasElement.querySelector<HTMLElement>('[data-action="leave-space-focus"]')!);
    await expect(args.onLeave).toHaveBeenCalled();
  },
};

/** Two spaces, as the fewest focus allows. */
export const TwoSpaces: Story = { args: { spaces: SPACES.slice(0, 2) } };
