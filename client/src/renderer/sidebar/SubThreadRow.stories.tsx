import type { Meta, StoryObj } from "@storybook/react-vite";
import { fireEvent, userEvent } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { inThreadList, sidebarStore, SUB_THREADS } from "../../../.storybook/samples/sidebar.tsx";
import { SubThreadRow } from "./SubThreadRow.tsx";

const row = (canvas: HTMLElement) => canvas.querySelector<HTMLElement>("[data-sub-thread]")!;

/**
 * A sub-thread under its coordinator: one line, its provider's mark, its
 * title and its state. Hover it for the card a thread row opens, right-click
 * for the same menu, double-click to rename.
 */
const meta = {
  title: "Sidebar/SubThreadRow",
  component: SubThreadRow,
  decorators: [inThreadList],
  parameters: mocked({
    store: sidebarStore(),
    bridge: { ask: { threadTuning: () => ({ type: "tuning", provider: "codex", model: "gpt-5", picked: true }) } },
  }),
  args: { thread: SUB_THREADS[1]!, current: false, live: false },
  argTypes: { current: { control: "boolean" }, live: { control: "boolean" } },
} satisfies Meta<typeof SubThreadRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** On a turn: the title shimmers beside a pulsing dot. */
export const Working: Story = { args: { live: true } };

export const Current: Story = { args: { current: true } };

/** Waiting on the operator: the waiting light. */
export const NeedsYou: Story = { args: { thread: SUB_THREADS[2]!, live: true } };

/** The full card, as a thread row's. */
export const HoverCardOpen: Story = {
  args: { live: true },
  play: async ({ canvasElement }) => {
    await userEvent.hover(row(canvasElement));
  },
};

export const ContextMenu: Story = {
  play: async ({ canvasElement }) => {
    const target = row(canvasElement);
    const box = target.getBoundingClientRect();
    fireEvent.contextMenu(target, { clientX: box.left + 40, clientY: box.top + 10 });
  },
};

export const Renaming: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.dblClick(row(canvasElement));
  },
};

/** Six sub-threads on three providers, in the order they were started. */
export const List: Story = {
  parameters: { controls: { disable: true } },
  render: () => (
    <div style={{ display: "grid" }}>
      {SUB_THREADS.map((t, at) => (
        <SubThreadRow key={t.id} thread={t} current={at === 1} live={at === 0 || at === 3 || at === 2} />
      ))}
    </div>
  ),
};
