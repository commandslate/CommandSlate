import type { Meta, StoryObj } from "@storybook/react-vite";
import { ExternalLink, LoaderCircle, ScrollText, Send } from "lucide-react";
import { fn } from "storybook/test";

import { CiButton } from "./CiButton.tsx";

/** The compact key Checks and Pull requests share: quiet until hovered, `fix` the one loud red one, `icon` square, `small` for a check's own line. */
const meta = {
  title: "CI/CiButton",
  component: CiButton,
  args: { onClick: fn(), children: "Open on the host" },
} satisfies Meta<typeof CiButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Quiet: Story = {};

export const Fix: Story = {
  args: {
    tone: "fix",
    children: (
      <>
        <Send size={12} />
        Send to thread
      </>
    ),
  },
};

export const FixBusy: Story = {
  args: {
    tone: "fix",
    disabled: true,
    children: (
      <>
        <LoaderCircle size={12} />
        Reading the log…
      </>
    ),
  },
};

export const Icon: Story = { args: { icon: true, "aria-label": "Open job", children: <ExternalLink size={13} /> } };

export const Pressed: Story = { args: { icon: true, "aria-pressed": true, "aria-label": "Hide log", children: <ScrollText size={13} /> } };

export const Disabled: Story = { args: { disabled: true } };

/** Each kind at both sizes, in both themes. */
export const BothThemes: Story = {
  parameters: { layout: "fullscreen", controls: { disable: true } },
  globals: { theme: "side-by-side" },
  render: () => (
    <div style={{ display: "grid", gap: 8 }}>
      {[false, true].map((small) => (
        <div key={String(small)} style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <CiButton small={small}>Open on the host</CiButton>
          <CiButton small={small} tone="fix">
            <Send size={12} />
            Send to thread
          </CiButton>
          <CiButton small={small} icon aria-label="Log">
            <ScrollText size={13} />
          </CiButton>
          <CiButton small={small} icon aria-pressed aria-label="Hide log">
            <ScrollText size={13} />
          </CiButton>
          <CiButton small={small} disabled>
            Disabled
          </CiButton>
        </div>
      ))}
    </div>
  ),
};
