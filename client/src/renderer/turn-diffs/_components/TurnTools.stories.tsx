import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { PATCHES } from "../../../../.storybook/fixtures/turns.ts";
import { useStore } from "../../store.ts";
import { TurnTools } from "./TurnTools.tsx";

const VIEW = { split: false, wrap: true, hideWhitespace: false, fileList: false };

function FromStore(props: Parameters<typeof TurnTools>[0]) {
  const view = useStore((s) => s.turnView);
  return <TurnTools {...props} view={view} />;
}

const meta = {
  title: "TurnDiffs/TurnTools",
  component: TurnTools,
  decorators: [(Story) => <div style={{ maxWidth: 820 }}>{Story()}</div>],
  args: {
    view: VIEW,
    files: 6,
    viewed: 2,
    added: 19,
    removed: 7,
    filtering: false,
    anyOpen: true,
    nothingListed: false,
    onFilter: fn(),
    onFoldAll: fn(),
    patch: () => PATCHES["turn-2"]!["acme-api"]!,
  },
  argTypes: {
    view: { control: "object" },
    files: { control: { type: "number", min: 0 } },
    viewed: { control: { type: "number", min: 0 } },
    patch: { control: false },
  },
} satisfies Meta<typeof TurnTools>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Viewed of files and the counts at the left; every tool inline at the right. The view toggles write the store, so they move only their own icons here. */
export const Default: Story = {};

/** Each tool that is on, pressed. */
export const AllOn: Story = { args: { view: { split: true, wrap: true, hideWhitespace: true, fileList: true }, filtering: true } };

/** Every file folded: the fold tool expands all. */
export const AllFolded: Story = { args: { anyOpen: false } };

/** A turn that changed nothing: no fold, no copy. */
export const NoFiles: Story = { args: { files: 0, viewed: 0, added: 0, removed: 0, anyOpen: false, nothingListed: true } };

/** Reading the view from the store, as Turn diffs does, so the toggles show their effect. */
export const Connected: Story = { render: (args) => <FromStore {...args} /> };

/** Narrow: the last tools spill into a menu. */
export const Narrow: Story = { decorators: [(Story) => <div style={{ width: 240 }}>{Story()}</div>] };

/** The spill menu, open, ticks on the tools that are on. */
export const NarrowMenuOpen: Story = {
  args: { view: { ...VIEW, hideWhitespace: true } },
  decorators: [(Story) => <div style={{ width: 240 }}>{Story()}</div>],
  play: clickFirst('[data-action="more-turn-tools"]'),
};
