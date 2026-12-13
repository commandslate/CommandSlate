import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { looksAsks, SAVED_BACKDROPS, withLooks } from "../../../../.storybook/samples/looks.tsx";
import { l10n } from "../../l10n.ts";
import { AppearanceSection } from "./AppearanceSection.tsx";

/**
 * The page reads the theme from the store's settings, which follow the
 * toolbar unless a story seeds its own pick. The tiles wear their own themes.
 */
const meta = {
  title: "Settings/AppearanceSection",
  component: AppearanceSection,
  decorators: [settingsColumn],
  parameters: mocked({ store: { status: SETTINGS_STATUS, settings: {} }, bridge: { ask: appSettingsAsks } }),
} satisfies Meta<typeof AppearanceSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The settings engine, plus the saved themes (`look1`). */
const LOOKS_STATUS = { ...SETTINGS_STATUS, capabilities: [...(SETTINGS_STATUS.capabilities ?? []), "look1"] };

/** Default theme in dark mode; every tile, select and switch answers a click. */
export const Default: Story = {};

/** Default theme in light mode. */
export const LightMode: Story = { parameters: mocked({ store: { settings: { themeMode: "light" } } }), globals: { theme: "light" } };

/** A named theme's dark side worn: that half of its card is ringed, and Dark mode is on. */
export const PinnedTheme: Story = { parameters: mocked({ store: { settings: { themeId: "netrunner" } } }), globals: { theme: "netrunner" } };

/** The same theme's light side: the other half, and Dark mode off. */
export const PinnedLightSide: Story = { parameters: mocked({ store: { settings: { themeId: "netrunner-light" } } }), globals: { theme: "netrunner-light" } };

/** Every sidebar row on, a colour-vision mode, the Phosphor pack and English: the changed rows have their dot and Reset. */
export const Customised: Story = {
  parameters: mocked({
    store: {
      settings: {
        sidebarRows: ["team"],
        colorVision: "deuteranopia",
        iconPack: "phosphor",
        language: "en",
      },
    },
  }),
};

/** Every sidebar row off. */
export const NoSidebarRows: Story = { parameters: mocked({ store: { settings: { sidebarRows: [] } } }) };

/** The colour-vision select, open on its modes. */
export const ColorVisionOpen: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: l10n.prefs.colorVision }));
  },
};

/** The engine refused a pick: its reason shows at the foot of the page. */
export const PickRefused: Story = {
  parameters: mocked({ bridge: { ask: { setSettings: () => ({ ok: false, reason: "settings.json is read-only." }) } } }),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("radio", { name: new RegExp(l10n.themes.slate) }));
  },
};

/** An engine with saved themes (`look1`): an agent's themes follow the built-ins, each tile in its own colours. */
export const SavedThemes: Story = {
  decorators: [withLooks],
  parameters: mocked({ store: { status: LOOKS_STATUS }, bridge: { ask: { ...appSettingsAsks, ...looksAsks() } } }),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('[data-theme-tile="custom.harbour"]')).not.toBeNull());
  },
};

/** A saved theme pinned and worn: its tile is ticked, the page wears it, and Dark mode goes inert. */
export const SavedThemeWorn: Story = {
  decorators: [withLooks],
  parameters: mocked({ store: { status: LOOKS_STATUS, settings: { themeId: "custom.harbour" } }, bridge: { ask: { ...appSettingsAsks, ...looksAsks() } } }),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('[data-theme-tile="custom.harbour"]')).toHaveAttribute("aria-checked", "true"));
  },
};

/** Saved backdrops, one chosen: their tiles follow Theme's and Off, with Remove for the one on and the glass dials under them. */
export const SavedBackdrops: Story = {
  decorators: [withLooks],
  parameters: mocked({ store: { status: LOOKS_STATUS }, bridge: { ask: { ...appSettingsAsks, ...looksAsks(undefined, SAVED_BACKDROPS, "dusk") } } }),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('[data-backdrop-tile="dusk"]')).toHaveAttribute("aria-checked", "true"));
    await expect(canvasElement.querySelector('[data-knob="clarity"]')).not.toBeNull();
  },
};

/** Side by side, for the page's own surfaces in both themes. */
export const BothThemes: Story = { parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
