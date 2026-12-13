import type { Meta, StoryObj } from "@storybook/react-vite";
import { Archive, CirclePause, Ellipsis, ExternalLink, FileDiff, Folder, GitBranch, GitMerge, Pencil, Pin, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { action } from "storybook/actions";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { l10n } from "../l10n.ts";
import { Button } from "./Button.tsx";
import { IconButton } from "./IconButton.tsx";
import { ContextMenu, Menu, MenuItem, MenuSeparator } from "./Menu.tsx";

const ICON = 14;

/** A thread's actions, as its row's menu lists them. Each choice logs, then closes the menu. */
function ThreadItems(props: { close: () => void }) {
  const pick = (name: string) => () => (action("pick")(name), props.close());
  return (
    <>
      <MenuItem icon={<ExternalLink size={ICON} />} data-action="pop-out" onClick={pick("pop-out")}>
        {l10n.threadPopOut}
      </MenuItem>
      <MenuItem icon={<Pin size={ICON} />} data-action="pin-thread" onClick={pick("pin-thread")}>
        {l10n.threadPin}
      </MenuItem>
      <MenuItem icon={<Archive size={ICON} />} data-action="archive-thread" onClick={pick("archive-thread")}>
        {l10n.archive}
      </MenuItem>
      <MenuItem icon={<Pencil size={ICON} />} data-action="rename-thread" onClick={pick("rename-thread")}>
        {l10n.rename}
      </MenuItem>
      <MenuItem icon={<FileDiff size={ICON} />} data-action="view-changes" onClick={pick("view-changes")}>
        {l10n.threadViewChanges}
      </MenuItem>
      <MenuItem icon={<GitMerge size={ICON} />} data-action="merge-base" disabled onClick={pick("merge-base")}>
        {l10n.threadMergeBaseInto("main")}
      </MenuItem>
      <MenuItem icon={<CirclePause size={ICON} />} data-action="suspend-thread" onClick={pick("suspend-thread")}>
        {l10n.threadSuspend}
      </MenuItem>
      <MenuSeparator />
      <MenuItem icon={<GitBranch size={ICON} />} hint="/Users/sample/Workspaces/acme/.worktrees/acme-api-sample" onClick={pick("open-worktree")}>
        {l10n.threadOpenFolder("acme-api-sample")}
      </MenuItem>
      <MenuItem icon={<Folder size={ICON} />} hint="/Users/sample/Workspaces/acme/acme-web" onClick={pick("open-folder")}>
        {l10n.threadOpenFolder("acme-web")}
      </MenuItem>
      <MenuSeparator />
      <MenuItem danger icon={<Trash2 size={ICON} />} data-action="delete-thread" onClick={pick("delete-thread")}>
        {l10n.threadDelete}
      </MenuItem>
    </>
  );
}

const meta = {
  title: "UI/Menu",
  component: Menu,
  subcomponents: { MenuItem, MenuSeparator, ContextMenu },
  args: {
    trigger: (open, toggle) => (
      <IconButton title={l10n.moreOptions} aria-label={l10n.moreOptions} aria-expanded={open} aria-pressed={open} onClick={toggle}>
        <Ellipsis size={ICON} />
      </IconButton>
    ),
    children: (close): ReactNode => <ThreadItems close={close} />,
    up: false,
    right: false,
    bare: false,
  },
  argTypes: {
    up: { control: "boolean" },
    right: { control: "boolean" },
    bare: { control: "boolean" },
    trigger: { control: false },
    children: { control: false },
  },
} satisfies Meta<typeof Menu>;

export default meta;
type Story = StoryObj<typeof meta>;

const openMenu = async (canvasElement: HTMLElement) => {
  await userEvent.click(within(canvasElement).getByRole("button"));
  await waitFor(() => expect(document.querySelector('[role="menu"], [role="dialog"]')).not.toBeNull());
};

/** Closed; click the trigger to open it. Outside clicks and Escape close it. */
export const Default: Story = {};

/** Open under its trigger: icons, a disabled choice, hints, separators and a red choice. */
export const Open: Story = { play: async ({ canvasElement }) => openMenu(canvasElement) };

/** Opens above when there is room, as the bottom bar's menus do. */
export const Up: Story = {
  args: { up: true },
  decorators: [
    (Story) => (
      <div style={{ paddingTop: 420 }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => openMenu(canvasElement),
};

/** Lined up with the trigger's right edge. */
export const RightAligned: Story = {
  args: { right: true },
  decorators: [
    (Story) => (
      <div style={{ display: "flex", justifyContent: "flex-end", width: 480 }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => openMenu(canvasElement),
};

/** A panel that lays itself out: no padding, its own parts. */
export const Bare: Story = {
  args: {
    bare: true,
    trigger: (open, toggle) => (
      <Button aria-expanded={open} onClick={toggle}>
        {l10n.agents.create}
      </Button>
    ),
    children: (close) => (
      <div style={{ width: 300, padding: 16, display: "grid", gap: 10 }}>
        <strong>{l10n.agents.create}</strong>
        <span style={{ color: "var(--cs-text-secondary)", fontSize: 12 }}>{l10n.agents.empty}</span>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button variant="quiet" onClick={close}>
            {l10n.cancel}
          </Button>
          <Button variant="primary" onClick={close}>
            {l10n.create}
          </Button>
        </div>
      </div>
    ),
  },
  play: async ({ canvasElement }) => openMenu(canvasElement),
};

/** `checked` makes a set of choices, one picked, as Select uses it. */
export const RadioItems: Story = {
  args: {
    trigger: (open, toggle) => (
      <Button aria-expanded={open} onClick={toggle}>
        {l10n.settingsAccessTitle}
      </Button>
    ),
    children: function Items(close) {
      return <AccessItems close={close} />;
    },
  },
  play: async ({ canvasElement }) => openMenu(canvasElement),
};

function AccessItems(props: { close: () => void }) {
  const [picked, setPicked] = useState<"auto" | "prompt">("prompt");
  const options = [
    { value: "auto" as const, label: l10n.accessFull, hint: l10n.accessFullAbout },
    { value: "prompt" as const, label: l10n.accessAsk, hint: l10n.accessAskAbout },
  ];
  return options.map((o) => (
    <MenuItem key={o.value} checked={o.value === picked} hint={o.hint} onClick={() => (setPicked(o.value), props.close())}>
      {o.label}
    </MenuItem>
  ));
}

/** A menu taller than the window is held inside it and scrolls. */
export const Long: Story = {
  args: {
    children: (close) =>
      Array.from({ length: 60 }, (_, i) => (
        <MenuItem key={i} icon={<Folder size={ICON} />} onClick={close}>
          {l10n.threadOpenFolder(`sample-repo-${i + 1}`)}
        </MenuItem>
      )),
  },
  play: async ({ canvasElement }) => openMenu(canvasElement),
};

type ContextStory = StoryObj<Meta<typeof ContextMenu>>;

/**
 * ContextMenu: opened where the pointer was. Any choice, a click outside, Escape, a scroll or a lost window calls `onClose`.
 * This is the page's menu (Linux, browser tabs, Storybook); a macOS app window shows the same items as a native menu instead.
 */
export const Context: ContextStory = {
  args: { at: { x: 80, y: 60 }, onClose: fn(), "data-panel": "thread-menu" },
  argTypes: { at: { control: "object" } },
  parameters: { controls: { include: ["at", "data-panel"] } },
  render: (args) => (
    <ContextMenu at={args.at} onClose={args.onClose} data-panel={args["data-panel"]}>
      <ThreadItems close={() => undefined} />
    </ContextMenu>
  ),
};

/** Right-click anywhere in the box to open the thread menu there. */
export const ContextOnRightClick: ContextStory = {
  parameters: { controls: { disable: true } },
  render: function Render() {
    const [at, setAt] = useState<{ x: number; y: number } | null>(null);
    return (
      <div
        style={{ width: 480, height: 280, border: "1px dashed var(--cs-border)", borderRadius: 8, display: "grid", placeItems: "center", color: "var(--cs-text-tertiary)" }}
        onContextMenu={(e) => (e.preventDefault(), setAt({ x: e.clientX, y: e.clientY }))}
      >
        Sample thread
        {at && (
          <ContextMenu at={at} onClose={() => setAt(null)} data-panel="thread-menu">
            <ThreadItems close={() => setAt(null)} />
          </ContextMenu>
        )}
      </div>
    );
  },
  play: async ({ canvasElement }) => {
    const box = within(canvasElement).getByText("Sample thread");
    await userEvent.pointer({ keys: "[MouseRight]", target: box });
    await waitFor(() => expect(document.querySelector('[data-panel="thread-menu"]')).not.toBeNull());
  },
};

/** MenuItem on its own: each of its looks, in a still menu. */
export const Items: ContextStory = {
  parameters: { controls: { disable: true } },
  render: () => (
    <div role="menu" style={{ width: 280, padding: 4, border: "1px solid var(--cs-border-strong)", borderRadius: 8, background: "var(--cs-surface-overlay)", display: "grid" }}>
      <MenuItem onClick={action("plain")}>{l10n.rename}</MenuItem>
      <MenuItem icon={<Pencil size={ICON} />} onClick={action("icon")}>
        {l10n.rename}
      </MenuItem>
      <MenuItem icon={<Folder size={ICON} />} hint="/Users/sample/Workspaces/acme/acme-api" onClick={action("hint")}>
        {l10n.threadOpenFolder("acme-api")}
      </MenuItem>
      <MenuItem checked onClick={action("checked")}>
        {l10n.prefs.diffBaseRemote}
      </MenuItem>
      <MenuItem checked={false} onClick={action("unchecked")}>
        {l10n.prefs.diffBaseLocal}
      </MenuItem>
      <MenuItem disabled icon={<GitMerge size={ICON} />} onClick={action("disabled")}>
        {l10n.threadMergeBaseInto("main")}
      </MenuItem>
      <MenuSeparator />
      <MenuItem danger icon={<Trash2 size={ICON} />} onClick={action("danger")}>
        {l10n.threadDelete}
      </MenuItem>
    </div>
  ),
};
