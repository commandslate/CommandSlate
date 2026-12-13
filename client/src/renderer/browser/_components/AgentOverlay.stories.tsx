import type { Meta, StoryObj } from "@storybook/react-vite";

import { IDLE_ACTIVITY, type BrowserActivity } from "../../../shared/browserControl.ts";
import { AgentOverlay } from "./AgentOverlay.tsx";

/** A stand-in for the page in the Browser's `<webview>`, which loads nothing outside Electron. */
function SamplePage() {
  return (
    <div style={{ position: "absolute", inset: 0, background: "#fff", color: "#111", font: "15px system-ui, sans-serif", padding: "20px 24px" }}>
      <h1 style={{ margin: "0 0 12px", fontSize: 28 }}>Checkout</h1>
      <p style={{ margin: "0 0 16px", color: "#444" }}>Your basket has two items.</p>
      <label style={{ display: "block", marginBottom: 6 }}>Email</label>
      <input readOnly value="kim@example.com" style={{ width: 260, padding: "6px 8px", font: "inherit", color: "#111", background: "#fff", border: "1px solid #bbb", borderRadius: 4 }} />
      <div style={{ marginTop: 16 }}>
        <button style={{ padding: "8px 16px", font: "inherit", borderRadius: 6, border: 0, background: "#2a6df4", color: "#fff" }}>Pay now</button>
      </div>
    </div>
  );
}

const meta = {
  title: "Browser/AgentOverlay",
  component: AgentOverlay,
  parameters: { layout: "fullscreen" },
  args: { activity: IDLE_ACTIVITY, onStop: () => {}, onResume: () => {}, onFit: () => {} },
  decorators: [
    (Story) => (
      <div style={{ position: "relative", height: 420, width: 520 }}>
        <SamplePage />
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AgentOverlay>;

export default meta;
type Story = StoryObj<typeof meta>;

const driving: BrowserActivity = { ...IDLE_ACTIVITY, driving: true, viewportWidth: 520 };

/** The agent clicking: the page lit, its pointer on the button with a ripple, and the caption with Stop. */
export const Clicking: Story = {
  args: { activity: { ...driving, label: 'Clicking button "Pay now"', cursor: { x: 70, y: 205, drag: false }, clicks: 1 } },
};

/** Typing into a field, which is outlined. */
export const Typing: Story = {
  args: { activity: { ...driving, label: 'Typing "kim@example.com"', focus: [24, 136, 260, 32] } },
};

/** A long action is cut short in the caption, and Stop stays whole. */
export const LongLabel: Story = {
  args: { activity: { ...driving, label: 'Dragging "A card with a very long title in the backlog column" to "Done"' } },
};

/** Working with no label yet. */
export const Using: Story = {
  args: { activity: driving },
};

/** The operator pressed Stop: the glow goes, and the caption offers to let it continue. */
export const Stopped: Story = {
  args: { activity: { ...IDLE_ACTIVITY, stopped: true } },
};

/** The agent laid the page out at a device size: the chip offers to fit it back to the panel. */
export const AtDeviceSize: Story = {
  args: { activity: { ...driving, label: "Laying the page out at tablet", viewport: "tablet" } },
};
