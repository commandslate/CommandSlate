import type { Meta, StoryObj } from "@storybook/react-vite";

import { l10n } from "../l10n.ts";
import { SurfaceMark, type Surface } from "./SurfaceMark.tsx";

const SURFACES: Surface[] = ["projects", "team"];

const meta = {
  title: "UI/SurfaceMark",
  component: SurfaceMark,
  args: { surface: "projects" },
  argTypes: {
    surface: { control: "inline-radio", options: SURFACES },
    size: { control: { type: "number", min: 12, max: 96 } },
  },
} satisfies Meta<typeof SurfaceMark>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 16px unless sized: line-drawn in the text colour, one part in the accent. */
export const Default: Story = {};

export const Team: Story = { args: { surface: "team" } };

/** Up to 20px the line is heavier, so a small mark holds beside its label. */
export const Sizes: Story = {
  parameters: { controls: { include: ["surface"] } },
  render: (args) => (
    <div style={{ display: "flex", gap: 16, alignItems: "end" }}>
      {[14, 16, 20, 21, 24, 32, 48, 64].map((size) => (
        <div key={size} style={{ display: "grid", justifyItems: "center", gap: 4, fontSize: 11, color: "var(--cs-text-tertiary)" }}>
          <SurfaceMark surface={args.surface} size={size} />
          {size}
        </div>
      ))}
    </div>
  ),
};

/** Every mark beside its view's name, as the sidebar's nav rows draw them. */
export const AllWithLabels: Story = {
  parameters: { controls: { include: ["size"] } },
  render: (args) => {
    const names: Record<Surface, string> = { projects: l10n.projects, team: l10n.team, insights: l10n.insights.title };
    return (
      <div style={{ display: "grid", gap: 10, color: "var(--cs-text-secondary)" }}>
        {SURFACES.map((surface) => (
          <div key={surface} style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <SurfaceMark surface={surface} size={args.size} />
            <span>{names[surface]}</span>
          </div>
        ))}
      </div>
    );
  },
};
