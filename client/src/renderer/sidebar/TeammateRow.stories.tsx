import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, fn, userEvent, waitFor } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { inThreadList, MATE_REVIEWER, MATE_SCOPER, MATE_TRIAGE, sidebarStore } from "../../../.storybook/samples/sidebar.tsx";
import { l10n } from "../l10n.ts";
import { TeammateRow } from "./TeammateRow.tsx";

const STATES = ["idle", "asleep", "working", "needsYou", "newReply", "error"] as const;

/** A click selects the teammate through the store; the bridge calls it makes show under Actions. */
const meta = {
  title: "Sidebar/TeammateRow",
  component: TeammateRow,
  decorators: [inThreadList],
  parameters: mocked({ store: sidebarStore() }),
  args: { mate: MATE_REVIEWER, current: false },
  argTypes: { current: { control: "boolean" } },
} satisfies Meta<typeof TeammateRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Working: a caption of what it is doing, and its light. */
export const Working: Story = {};

/** With no caption the role's name stands under its name. */
export const Idle: Story = { args: { mate: MATE_SCOPER } };

export const NeedsYou: Story = { args: { mate: MATE_TRIAGE } };

export const Current: Story = { args: { current: true } };

export const LongCaption: Story = {
  args: {
    mate: {
      ...MATE_TRIAGE,
      name: "Release notes and changelog keeper",
      caption: "Proposed: split the checkout flow test into three, and quarantine the one that times out on CI",
    },
  },
};

/** Every presence state, each with its light. */
export const EveryState: Story = {
  parameters: { controls: { disable: true } },
  render: () => (
    <div style={{ display: "grid" }}>
      {STATES.map((state, at) => (
        <TeammateRow key={state} mate={{ ...MATE_SCOPER, id: `m-${state}`, name: state, hue: at, caption: undefined, state }} current={false} />
      ))}
    </div>
  ),
};

export const BothThemes: Story = { ...EveryState, parameters: { ...EveryState.parameters, layout: "fullscreen" }, globals: { theme: "side-by-side" } };

/** Right-clicked: the menu offers to close the two idle threads it started, each with its sub-threads. */
export const ContextMenuCloseIdle: Story = {
  args: { mate: MATE_SCOPER, closeIdle: { count: 2, run: fn() } },
  play: async ({ canvasElement, args }) => {
    const row = canvasElement.querySelector<HTMLElement>("[data-teammate]")!;
    const box = row.getBoundingClientRect();
    fireEvent.contextMenu(row, { clientX: box.left + 40, clientY: box.top + 20 });
    const item = await waitFor(() => document.querySelector<HTMLButtonElement>('[data-panel="teammate-menu"] [data-action="close-idle-threads"]') ?? Promise.reject(new Error("no item")));
    await expect(item).toHaveTextContent(l10n.spaceMenu.closeIdle(2));
    await userEvent.click(item);
    await expect(args.closeIdle?.run).toHaveBeenCalledOnce();
  },
};
