import type { Meta, StoryObj } from "@storybook/react-vite";
import { FolderPlus, PanelBottom, Search, Settings } from "lucide-react";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { l10n } from "../l10n.ts";
import { IconButton } from "./IconButton.tsx";
import { TooltipLayer } from "./Tooltip.tsx";

/** A row of icon buttons, each named only by its title, as the sidebar's bars are. */
function Bar() {
  return (
    <div style={{ display: "flex", gap: 4 }}>
      <IconButton title={l10n.newWorkspace}>
        <FolderPlus size={17} />
      </IconButton>
      <IconButton title={l10n.search}>
        <Search size={17} />
      </IconButton>
      <IconButton title={l10n.menu.toggleTerminal}>
        <PanelBottom size={17} />
      </IconButton>
      <IconButton title={l10n.settings}>
        <Settings size={17} />
      </IconButton>
    </div>
  );
}

/**
 * The app's tooltips: any `title`, shown by the one layer the window mounts.
 * Rest on a button for a quarter of a second and its tooltip shows; glide to
 * the next and that one shows at once. Under, or over when there is no room.
 */
const meta = {
  title: "UI/Tooltip",
  component: Bar,
  decorators: [
    (Story) => (
      <>
        <Story />
        <TooltipLayer />
      </>
    ),
  ],
} satisfies Meta<typeof Bar>;
export default meta;

type Story = StoryObj<typeof meta>;

export const IconBar: Story = {
  play: async ({ canvasElement }) => {
    // The play drives the one pointer itself. Headless Chromium on Linux (CI)
    // also has a real one, resting at the page's top-left corner: when
    // Storybook takes its loading cover away, that pointer passes onto <body>,
    // and when that lands just after the hover below, the layer rightly takes
    // it as the pointer leaving the button and never opens the tooltip. Real
    // pointer events are kept from the layer until the play is done.
    const real = (e: Event) => {
      if (e.isTrusted) e.stopImmediatePropagation();
    };
    window.addEventListener("pointerover", real, true);
    window.addEventListener("pointerout", real, true);
    try {
      const settings = within(canvasElement).getByRole("button", { name: l10n.settings });
      await userEvent.hover(settings);
      // The tooltip opens a quarter second in. waitFor's own 1s leaves a busy
      // machine no room: a page stalled past it has the open timer and the
      // timeout come due together, and the timeout wins before React draws.
      await waitFor(() => expect(document.querySelector("[data-tooltip]")).toHaveTextContent(l10n.settings), { timeout: 5000 });
      // Its name stays for a screen reader once the title is taken over.
      await expect(settings).toHaveAttribute("aria-label", l10n.settings);
    } finally {
      window.removeEventListener("pointerover", real, true);
      window.removeEventListener("pointerout", real, true);
    }
  },
};
