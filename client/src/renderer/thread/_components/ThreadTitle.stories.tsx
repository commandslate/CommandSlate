import type { Meta, StoryObj } from "@storybook/react-vite";
import { fireEvent, userEvent } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { BOARD } from "../../../../.storybook/mocks/sampleBoard.ts";
import { View } from "../../shell/View.tsx";
import { TooltipLayer } from "../../ui/Tooltip.tsx";
import { ThreadTitle } from "./ThreadTitle.tsx";

const THREAD = (BOARD.threads ?? []).find((t) => t.id === "t-rate") ?? { id: "t-rate", title: "Add rate limiting", provider: "claude" };

/** The thread's title as the thread view's header draws it, over an empty view. */
function Header() {
  return (
    <div style={{ display: "flex", height: 220 }}>
      <View title={THREAD.title ?? ""} titleAs={<ThreadTitle thread={THREAD} />}>
        <div />
      </View>
      {/* As App.tsx mounts it, so the title's tooltip is the app's own. */}
      <TooltipLayer />
    </div>
  );
}

const title = () => document.querySelector<HTMLButtonElement>('[data-part="thread-title"]');

/**
 * The open thread's title in its header: plain words until pointed at or
 * focused, then a soft chip with an "Edit thread title" tooltip. A click
 * renames it in place; a right click offers Regenerate title and Rename title.
 */
const meta = {
  title: "Thread/ThreadTitle",
  component: Header,
  parameters: { layout: "fullscreen", ...mocked({ store: { ...BOARD, status: { ...BOARD.status, capabilities: [...(BOARD.status?.capabilities ?? []), "name1"] } } as never }) },
} satisfies Meta<typeof Header>;

export default meta;
type Story = StoryObj<typeof meta>;

/** At rest: the words alone. Point at it to see the chip and its tooltip. */
export const Default: Story = {};

/** Tabbed to: the chip and the focus ring. */
export const KeyboardFocus: Story = { play: async () => void (await userEvent.tab()) };

/** Right-clicked: Regenerate title and Rename title. */
export const MenuOpen: Story = {
  play: async () => {
    const el = title();
    if (!el) return;
    const box = el.getBoundingClientRect();
    fireEvent.contextMenu(el, { clientX: box.left + 12, clientY: box.bottom + 4 });
  },
};

/** Clicked: the title is a field, Enter saves and Escape puts it back. */
export const Renaming: Story = { play: async () => void (title() && (await userEvent.click(title()!))) };

/** Naming it again from its brief: an engine that never answers keeps it busy. */
export const Regenerating: Story = {
  play: async () => {
    const el = title();
    if (!el) return;
    fireEvent.contextMenu(el, { clientX: 40, clientY: 40 });
    const item = await new Promise<HTMLElement | null>((done) => setTimeout(() => done(document.querySelector<HTMLElement>('[data-action="regenerate-thread-title"]')), 50));
    if (item) await userEvent.click(item);
  },
};
