import type { Meta, StoryObj } from "@storybook/react-vite";
import { Pin } from "lucide-react";
import { fn } from "storybook/test";

import { inThreadList } from "../../../../.storybook/samples/sidebar.tsx";
import { l10n } from "../../l10n.ts";
import { DropZone, THREAD_DRAG } from "./DropZone.tsx";

/** A stand-in thread row to drag: it carries a thread id the way a real row does. */
function DragMe() {
  return (
    <div
      draggable
      onDragStart={(e) => (e.dataTransfer.setData(THREAD_DRAG, "t-sample"), (e.dataTransfer.effectAllowed = "move"))}
      style={{ padding: "6px 10px", border: "1px dashed var(--cs-border-strong)", borderRadius: "var(--cs-radius-md)", cursor: "grab", marginBottom: 12 }}
    >
      Drag me onto the zone
    </div>
  );
}

const zoneStyle = { display: "flex", gap: 8, alignItems: "center", padding: 12, minHeight: 48, border: "1px solid var(--cs-border)", borderRadius: "var(--cs-radius-md)" } as const;

/** Lights the zone as a thread is dragged over it, the way the thread list's own drag does. */
const lightUp = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const zone = canvasElement.querySelector<HTMLElement>("[data-zone]")!;
  // Chrome builds a DragEvent only around a real DataTransfer, and fireEvent copies one into an empty one, so the event is made here.
  const dataTransfer = new DataTransfer();
  dataTransfer.setData(THREAD_DRAG, "t-sample");
  zone.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer }));
};

/**
 * Part of the thread list a dragged thread can be let go on. Drag the
 * dashed row onto it; the drop shows under Actions.
 */
const meta = {
  title: "Sidebar/DropZone",
  component: DropZone,
  decorators: [inThreadList],
  args: {
    zone: "pinned",
    active: true,
    tint: true,
    onDrop: fn(),
    children: (
      <span style={zoneStyle}>
        <Pin size={15} />
        {l10n.threadDropToPin}
      </span>
    ),
  },
  argTypes: { active: { control: "boolean" }, tint: { control: "boolean" }, zone: { control: "text" } },
  render: (args) => (
    <>
      <DragMe />
      <DropZone {...args} />
    </>
  ),
} satisfies Meta<typeof DropZone>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Waiting for a drag. */
export const Default: Story = {};

/** A thread over it: tinted, and `data-over` set. */
export const DragOver: Story = { play: lightUp };

/** Off: nothing it would change is being dragged, so a drag over it stays dark. */
export const Inactive: Story = { args: { active: false }, play: lightUp };

/** Children as a function of whether the drag is over it. */
export const RenderProp: Story = {
  args: {
    children: (over: boolean) => <span style={zoneStyle}>{over ? l10n.threadDropToArchive : l10n.archiveRow}</span>,
  },
  play: lightUp,
};
