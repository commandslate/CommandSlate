import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import { l10n } from "../../l10n.ts";
import { PlusChips } from "./PlusChips.tsx";

const meta = {
  title: "Chat/PlusChips",
  component: PlusChips,
  args: { research: true, onResearchOff: fn(), diagram: true, onDiagramOff: fn() },
  argTypes: {
    research: { control: "boolean" },
    diagram: { control: "boolean" },
  },
  // The chips hold their own modes, so switching one off shows; the callbacks still log.
  render: function Render(args) {
    const [research, setResearch] = useState(args.research);
    const [diagram, setDiagram] = useState(args.diagram);
    return (
      <PlusChips
        research={research}
        onResearchOff={() => (setResearch(false), args.onResearchOff())}
        diagram={diagram}
        onDiagramOff={() => (setDiagram(false), args.onDiagramOff())}
      />
    );
  },
} satisfies Meta<typeof PlusChips>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Research mode and diagram mode both on. */
export const ResearchAndDiagram: Story = {};

export const ResearchOnly: Story = { args: { diagram: false } };

/** Diagram mode on: a click on the chip switches it off. */
export const DiagramOnly: Story = {
  args: { research: false },
  play: async ({ canvasElement, args }) => {
    const chip = within(canvasElement).getByText(l10n.plus.diagram);
    await userEvent.click(chip);
    await expect(args.onDiagramOff).toHaveBeenCalled();
    await expect(within(canvasElement).queryByText(l10n.plus.diagram)).toBeNull();
  },
};

/** Nothing added: nothing drawn. */
export const Empty: Story = { args: { research: false, diagram: false } };
