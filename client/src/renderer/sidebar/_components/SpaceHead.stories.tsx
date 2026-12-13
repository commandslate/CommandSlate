import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { ACME, inThreadList, sidebarStore } from "../../../../.storybook/samples/sidebar.tsx";
import { l10n } from "../../l10n.ts";
import { SpaceHead, type SpaceActions } from "./SpaceHead.tsx";

const actions = (idle: number): SpaceActions => ({
  open: fn(),
  newThread: fn(),
  repos: ACME.folders,
  newThreadOn: fn(),
  changeRoot: fn(),
  settings: fn(),
  remove: fn(),
  closeIdle: { count: idle, run: fn() },
});

/** Opens the space's … menu and finds its Close idle threads… item. */
const closeIdleItem = async (canvasElement: HTMLElement) => {
  await userEvent.click(within(canvasElement).getByRole("button", { name: l10n.spaceMore(ACME.label) }));
  return waitFor(() => document.querySelector<HTMLButtonElement>('[data-action="close-idle-threads"]') ?? Promise.reject(new Error("no Close idle threads item")));
};

/** A space's head; its … menu (and right-click) holds what the space can do. */
const meta = {
  title: "Sidebar/SpaceHead",
  component: SpaceHead,
  decorators: [inThreadList],
  parameters: mocked({ store: sidebarStore() }),
  args: { workspace: ACME, current: true, working: false, folded: false, waiting: 0, actions: actions(3) },
} satisfies Meta<typeof SpaceHead>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Three idle threads: the menu offers to close them, counted, behind the close-threads question. */
export const CloseIdleThreads: Story = {
  play: async ({ canvasElement, args }) => {
    const item = await closeIdleItem(canvasElement);
    await expect(item).toHaveTextContent(l10n.spaceMenu.closeIdle(3));
    await expect(item).toBeEnabled();
    await userEvent.click(item);
    await expect(args.actions.closeIdle?.run).toHaveBeenCalledOnce();
  },
};

/** Nothing idle: the item stays, disabled, and says why. */
export const NoIdleThreads: Story = {
  args: { actions: actions(0) },
  play: async ({ canvasElement }) => {
    const item = await closeIdleItem(canvasElement);
    await expect(item).toBeDisabled();
    await expect(item).toHaveTextContent(l10n.spaceMenu.closeIdleNone);
  },
};

/** Opens the space's … menu, then its Sharing submenu, and returns the three options by state. */
const sharingItems = async (canvasElement: HTMLElement) => {
  await userEvent.click(within(canvasElement).getByRole("button", { name: l10n.spaceMore(ACME.label) }));
  const sub = await waitFor(() => document.querySelector<HTMLElement>('[data-action="space-sharing"]') ?? Promise.reject(new Error("no Sharing submenu")));
  await userEvent.click(sub);
  const option = (key: string) =>
    waitFor(() => document.querySelector<HTMLButtonElement>(`[data-action="space-sharing-${key}"]`) ?? Promise.reject(new Error(`no Sharing ${key} option`)));
  return { on: await option("on"), off: await option("off"), auto: await option("auto") };
};

const shared = (value: boolean | null, shown = value === true): SpaceActions => ({ ...actions(3), sharing: { value, shown, set: fn() } });

/** Sharing on Auto, not visible on a connected computer: no mark on the row, and the menu ticks Auto; picking Enabled stores true. */
export const SharingAuto: Story = {
  args: { actions: shared(null) },
  play: async ({ canvasElement, args }) => {
    await expect(canvasElement.querySelector("[data-space-sharing]")).toBeNull();
    const items = await sharingItems(canvasElement);
    await expect(items.auto).toHaveAttribute("aria-checked", "true");
    await expect(items.on).toHaveAttribute("aria-checked", "false");
    await userEvent.click(items.on);
    await expect(args.actions.sharing?.set).toHaveBeenCalledWith(true);
  },
};

/** Sharing on Auto with its Run on a connected computer: the row shows the mark, the menu ticks Auto. */
export const SharingAutoShown: Story = {
  args: { actions: shared(null, true) },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-space-sharing]")).toHaveAttribute("data-space-sharing", "on");
    const items = await sharingItems(canvasElement);
    await expect(items.auto).toHaveAttribute("aria-checked", "true");
  },
};

/** Sharing enabled: the row shows the shown-on-paired-computers mark, and the menu ticks Enabled. */
export const SharingEnabled: Story = {
  args: { actions: shared(true) },
  play: async ({ canvasElement, args }) => {
    const mark = canvasElement.querySelector("[data-space-sharing]");
    await expect(mark).toHaveAttribute("data-space-sharing", "on");
    await expect(mark).toHaveAttribute("title", l10n.spaceMenu.sharingShown);
    const items = await sharingItems(canvasElement);
    await expect(items.on).toHaveAttribute("aria-checked", "true");
    await userEvent.click(items.auto);
    await expect(args.actions.sharing?.set).toHaveBeenCalledWith(null);
  },
};

/** Sharing disabled: no mark on the row, and the menu ticks Disabled. */
export const SharingDisabled: Story = {
  args: { actions: shared(false) },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-space-sharing]")).toBeNull();
    const items = await sharingItems(canvasElement);
    await expect(items.off).toHaveAttribute("aria-checked", "true");
  },
};

/** Sharing enabled but no paired computer connected: no mark on the row, the menu still ticks Enabled. */
export const SharingOffline: Story = {
  args: { actions: shared(true, false) },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-space-sharing]")).toBeNull();
    const items = await sharingItems(canvasElement);
    await expect(items.on).toHaveAttribute("aria-checked", "true");
  },
};

/** No computer paired, or a space mirrored from another: no Sharing submenu and no mark. */
export const NoSharing: Story = {
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-space-sharing]")).toBeNull();
    await userEvent.click(within(canvasElement).getByRole("button", { name: l10n.spaceMore(ACME.label) }));
    await waitFor(() => document.querySelector('[data-action="close-idle-threads"]') ?? Promise.reject(new Error("menu not open")));
    await expect(document.querySelector('[data-action="space-sharing"]')).toBeNull();
  },
};
