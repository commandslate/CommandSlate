import type { Meta, StoryObj } from "@storybook/react-vite";
import { Plus } from "lucide-react";
import { fn } from "storybook/test";

import { l10n } from "../l10n.ts";
import { Button } from "./Button.tsx";

const VARIANTS = [undefined, "primary", "danger", "subtle", "quiet"] as const;

const meta = {
  title: "UI/Button",
  component: Button,
  args: { children: l10n.create, onClick: fn() },
  argTypes: {
    variant: { control: "select", options: VARIANTS },
    size: { control: "inline-radio", options: [undefined, "large"] },
    disabled: { control: "boolean" },
  },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Outlined, the default. */
export const Default: Story = {};

export const Primary: Story = { args: { variant: "primary" } };

export const Danger: Story = { args: { variant: "danger", children: l10n.archive } };

export const Subtle: Story = { args: { variant: "subtle" } };

export const Quiet: Story = { args: { variant: "quiet", children: l10n.cancel } };

/** A screen's last step. */
export const Large: Story = { args: { variant: "primary", size: "large" } };

export const Disabled: Story = { args: { variant: "primary", disabled: true } };

export const WithIcon: Story = {
  args: {
    children: (
      <>
        <Plus size={14} aria-hidden />
        {l10n.newThread}
      </>
    ),
  },
};

const row = { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" } as const;

/** Every variant at both sizes, enabled and disabled; pick "side by side" in the toolbar for both themes at once. */
export const Matrix: Story = {
  parameters: { controls: { disable: true } },
  render: () => (
    <div style={{ display: "grid", gap: 12 }}>
      {([undefined, "large"] as const).map((size) =>
        [false, true].map((disabled) => (
          <div key={`${size}-${disabled}`} style={row}>
            {VARIANTS.map((variant) => (
              <Button key={variant ?? "default"} variant={variant} size={size} disabled={disabled}>
                {variant === "danger" ? l10n.archive : variant === "quiet" ? l10n.cancel : l10n.create}
              </Button>
            ))}
          </div>
        )),
      )}
    </div>
  ),
};

/** The matrix in the light theme and the dark Default together. */
export const BothThemes: Story = {
  ...Matrix,
  parameters: { ...Matrix.parameters, layout: "fullscreen" },
  globals: { theme: "side-by-side" },
};
