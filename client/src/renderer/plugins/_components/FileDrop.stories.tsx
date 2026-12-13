import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { threadStore } from "../../../../.storybook/samples/deck.tsx";
import { PluginSurface } from "../../../../.storybook/samples/plugins.tsx";

/**
 * The deck catalog's FileDrop on a strict deck-catalog surface. A file taken
 * is handed to the (mock) main process, then written to the data model as
 * `{path, name, size, type, width, height}`, printed under the surface; its
 * event is logged as `plugin action`. The preview Image reads `dropped/` through
 * the engine, which Storybook has not, so it shows the missing mark.
 */
const meta = {
  title: "Plugins/FileDrop",
  component: PluginSurface,
  args: {
    components: [
      { id: "root", component: "Column", children: ["drop", "preview"] },
      {
        id: "drop",
        component: "FileDrop",
        value: { "@path": "/wallpaper" },
        accept: "image/*",
        maxSize: 20971520,
        label: "Drop a wallpaper to make a theme from it",
        action: { event: { name: "createTheme", userMessage: "Make a theme from this wallpaper", context: { wallpaper: { "@path": "/wallpaper/path" } } } },
      },
      { id: "preview", component: "Image", url: { "@path": "/wallpaper/path" }, description: "The dropped wallpaper", variant: "mediumFeature" },
    ],
    dataModel: { wallpaper: { path: "" } },
    showData: true,
  },
  // A workspace is open, so the drop has somewhere to copy to.
  parameters: { layout: "centered", ...mocked({ store: threadStore() }) },
} satisfies Meta<typeof PluginSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Wallpaper: Story = {};

/** Several files at once write a list. */
export const Many: Story = {
  args: {
    components: [{ id: "root", component: "FileDrop", value: { "@path": "/files" }, multiple: true }],
    dataModel: { files: [] },
  },
};

/** A file chosen is copied and written as the copy's dropped/ path, never where it came from. */
export const Chosen: Story = {
  play: async ({ canvasElement }) => {
    const input = canvasElement.querySelector<HTMLInputElement>("input[type=file]")!;
    await userEvent.upload(input, new File([new Uint8Array([1, 2, 3])], "beach.png", { type: "image/png" }));
    await waitFor(() => expect(within(canvasElement).getByText(/dropped\/beach\.png/)).toBeInTheDocument());
  },
};
