import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { l10n } from "../l10n.ts";
import { Sized } from "../shell/Sized.tsx";
import { PANEL_LIMITS, toggleSidebar, useStore, type PanelName } from "../store.ts";
import { Eyebrow } from "./Eyebrow.tsx";
import { Panel, PanelJoin } from "./Panel.tsx";
import { EdgeGrab, Splitter } from "./Splitter.tsx";

/** Every panel at its starting size, so a drag in one story never carries into the next. */
const START = mocked({
  store: (s) => ({
    sizes: { ...s.sizes, sidebar: PANEL_LIMITS.sidebar.initial, dock: PANEL_LIMITS.dock.initial, terminal: PANEL_LIMITS.terminal.initial, terminalList: 160 },
  }),
});

/** A panel that names itself and says how big the store has it. */
function Labelled(props: { label: string; panel?: PanelName }) {
  const size = useStore((s) => (props.panel ? s.sizes[props.panel] : null));
  return (
    <div style={{ padding: 12, display: "grid", gap: 6, alignContent: "start" }}>
      <Eyebrow>{props.label}</Eyebrow>
      {size !== null && <span style={{ fontSize: 12, color: "var(--cs-text-tertiary)" }}>{size}px</span>}
    </div>
  );
}

const frame = { height: 360, display: "flex", position: "relative", background: "var(--cs-frame)" } as const;

/** The thread list and the view, as the window lays them out: the seam grows the list as it moves right and folds it below half its minimum. */
function SidebarLayout() {
  const width = useStore((s) => s.sizes.sidebar);
  const open = useStore((s) => s.sidebarOpen);
  return (
    <div style={frame}>
      {open ? (
        <>
          <Sized width={width}>
            <Panel as="aside">
              <Labelled label={l10n.threads} panel="sidebar" />
            </Panel>
          </Sized>
          <Splitter seam panel="sidebar" axis="x" grows={1} label={l10n.resizeThreadList} fold={toggleSidebar} />
        </>
      ) : (
        <EdgeGrab panel="sidebar" label={l10n.resizeThreadList} unfold={toggleSidebar} fold={toggleSidebar} />
      )}
      <Sized fill>
        <Panel as="main">
          <Labelled label={l10n.threadViewChanges} />
        </Panel>
      </Sized>
    </div>
  );
}

const meta = {
  title: "UI/Splitter",
  component: Splitter,
  parameters: { layout: "fullscreen", ...START },
  args: { panel: "sidebar", axis: "x", grows: 1, label: l10n.resizeThreadList, seam: true },
  argTypes: {
    panel: { control: "inline-radio", options: Object.keys(PANEL_LIMITS) },
    axis: { control: "inline-radio", options: ["x", "y"] },
    grows: { control: "inline-radio", options: [1, -1] },
    label: { control: "text" },
    seam: { control: "boolean" },
  },
  render: () => <SidebarLayout />,
} satisfies Meta<typeof Splitter>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Drag the seam, or focus it and use ← →; a double click puts the default width back. */
export const ThreadList: Story = { parameters: { controls: { disable: true } } };

/** Dragged past half its minimum the list folds; a drag from the window's left edge brings it back. */
export const ThreadListFold: Story = {
  parameters: { controls: { disable: true } },
  play: async ({ canvasElement }) => {
    const handle = within(canvasElement).getByRole("separator", { name: l10n.resizeThreadList });
    const box = handle.getBoundingClientRect();
    const x = box.left;
    handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1, clientX: x, clientY: 100 }));
    window.dispatchEvent(new PointerEvent("pointermove", { buttons: 1, clientX: 60, clientY: 100 }));
    window.dispatchEvent(new PointerEvent("pointerup", { clientX: 60, clientY: 100 }));
    await waitFor(() => expect(within(canvasElement).getByRole("separator", { name: l10n.resizeThreadList })).not.toHaveAttribute("aria-valuenow"));
    const edge = within(canvasElement).getByRole("separator", { name: l10n.resizeThreadList });
    edge.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1, clientX: 2, clientY: 100 }));
    window.dispatchEvent(new PointerEvent("pointermove", { buttons: 1, clientX: 40, clientY: 100 }));
    window.dispatchEvent(new PointerEvent("pointermove", { buttons: 1, clientX: 100, clientY: 100 }));
    window.dispatchEvent(new PointerEvent("pointerup", { clientX: 100, clientY: 100 }));
    await waitFor(() => expect(within(canvasElement).getByRole("separator", { name: l10n.resizeThreadList })).toHaveAttribute("aria-valuenow", String(PANEL_LIMITS.sidebar.min + 60)));
  },
};

/** The terminal panel across the foot: dragging up grows it; its grab band lies over the panel's top edge, with no line. */
export const Terminal: Story = {
  args: { panel: "terminal", axis: "y", grows: -1, label: l10n.resizeTerminal },
  parameters: { controls: { disable: true } },
  render: function Render() {
    const height = useStore((s) => s.sizes.terminal);
    return (
      <div style={{ ...frame, height: 640, flexDirection: "column" }}>
        <Sized fill>
          <Panel as="main">
            <Labelled label={l10n.threadViewChanges} />
          </Panel>
        </Sized>
        <Splitter edge panel="terminal" axis="y" grows={-1} label={l10n.resizeTerminal} />
        <Sized height={height}>
          <Panel>
            <Labelled label={l10n.terminal} panel="terminal" />
          </Panel>
        </Sized>
      </div>
    );
  },
};

/** The dock inside the thread's shared panel: dragging the 1px seam left grows the dock. */
export const DockSeam: Story = {
  args: { panel: "dock", axis: "x", grows: -1, label: l10n.resizeDock, seam: true },
  parameters: { controls: { disable: true } },
  render: function Render() {
    const width = useStore((s) => s.sizes.dock);
    return (
      <div style={frame}>
        <div style={{ flex: 1, minWidth: 0, display: "flex", background: "var(--cs-panel-chat)", overflow: "hidden" }}>
          <PanelJoin.Provider value>
            <Sized fill>
              <Panel as="main">
                <Labelled label={l10n.threadViewChanges} />
              </Panel>
            </Sized>
            <Splitter seam panel="dock" axis="x" grows={-1} label={l10n.resizeDock} />
            <Sized width={width}>
              <Panel>
                <Labelled label={l10n.resizeDock} panel="dock" />
              </Panel>
            </Sized>
          </PanelJoin.Provider>
        </div>
      </div>
    );
  },
};

/** The keys move it 16px a press and the store keeps the new size. */
export const Keyboard: Story = {
  parameters: { controls: { disable: true } },
  play: async ({ canvasElement }) => {
    const handle = within(canvasElement).getByRole("separator", { name: l10n.resizeThreadList });
    const start = Number(handle.getAttribute("aria-valuenow"));
    handle.focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    await waitFor(() => expect(handle).toHaveAttribute("aria-valuenow", String(start + 32)));
    await userEvent.dblClick(handle);
    await waitFor(() => expect(handle).toHaveAttribute("aria-valuenow", String(PANEL_LIMITS.sidebar.initial)));
  },
};

/** At its widest a drag or a key further does nothing. */
export const AtTheLimit: Story = {
  parameters: { controls: { disable: true }, ...mocked({ store: (s) => ({ sizes: { ...s.sizes, sidebar: PANEL_LIMITS.sidebar.max } }) }) },
};
