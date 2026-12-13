import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { PluginSurface } from "../../../../.storybook/samples/plugins.tsx";

const PALETTE = { bg: "#0f1115", surface: "#181b22", text: "#e6e8ee", muted: "#4b5563", accent: "#7c9cff" };

/**
 * The deck catalog's colours on a strict deck-catalog surface: ColorSwatch
 * chips with their AA badge on the palette's background, and ColorInputs
 * that write the picked hex into the data model, printed under it.
 */
const meta = {
  title: "Plugins/Color",
  component: PluginSurface,
  args: {
    components: [
      { id: "root", component: "Column", children: ["chips", "edit"] },
      { id: "chips", component: "Column", children: ["c_bg", "c_surface", "c_text", "c_muted", "c_accent"] },
      { id: "c_bg", component: "ColorSwatch", color: { "@path": "/bg" }, label: "Background" },
      { id: "c_surface", component: "ColorSwatch", color: { "@path": "/surface" }, label: "Surface" },
      { id: "c_text", component: "ColorSwatch", color: { "@path": "/text" }, label: "Text", background: { "@path": "/bg" } },
      { id: "c_muted", component: "ColorSwatch", color: { "@path": "/muted" }, label: "Muted", background: { "@path": "/bg" } },
      { id: "c_accent", component: "ColorSwatch", color: { "@path": "/accent" }, label: "Accent", background: { "@path": "/bg" } },
      { id: "edit", component: "Row", children: ["i_accent", "i_text"] },
      { id: "i_accent", component: "ColorInput", value: { "@path": "/accent" }, label: "Accent" },
      { id: "i_text", component: "ColorInput", value: { "@path": "/text" }, label: "Text" },
    ],
    dataModel: PALETTE,
    showData: true,
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof PluginSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A wallpaper theme's palette: Muted fails AA as text on the background. */
export const Palette: Story = {};

/** Typing a warmer accent rewrites its chip from the data model. */
export const WarmerAccent: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const field = await canvas.findByRole("textbox", { name: "Accent as hex" });
    await userEvent.clear(field);
    await userEvent.type(field, "#e8a06b");
    await waitFor(() => expect(canvas.getByRole("img", { name: "Accent #e8a06b" })).toBeInTheDocument());
  },
};

/** A ColorInput whose value is not bound has nowhere to write, so it is drawn inert. */
export const Unbound: Story = {
  args: {
    components: [{ id: "root", component: "ColorInput", value: "#7c9cff", label: "Accent" }],
    dataModel: {},
  },
};
