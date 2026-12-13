// Every story wears the app's tokens and page styles, and the theme the
// toolbar picks on <html>'s `data-theme` and `data-vision`, as App.tsx
// puts them there. The bridge stand-in goes in first: the store reads it
// as it loads.
import "./mocks/install.ts";

import "@xterm/xterm/css/xterm.css";
import "../src/renderer/styles/tokens.css";
import "../src/renderer/styles/global.scss";
import "./preview.scss";

import type { Decorator, Preview } from "@storybook/react-vite";

import { forgetAll } from "../src/renderer/lib/remembered.ts";
import { THEMES, VISIONS } from "../src/renderer/lib/theme.ts";
import { getState } from "../src/renderer/store.ts";
import { setBridgeMock } from "./mocks/bridge.ts";
import type { MockParameters } from "./mocks/index.ts";
import { seedStore, updateStore } from "./mocks/store.ts";

/** The toolbar's extra choice: the light theme and the dark Default, one beside the other. */
const SIDE_BY_SIDE = "side-by-side";
const PAIR = ["light", "carbon"] as const;

const themeTitle: Record<string, string> = { light: "Light", carbon: "Carbon (Default dark)", slate: "Slate", netrunner: "Netrunner", "mercury-dark": "Mercury dark", "slate-light": "Slate light", "netrunner-light": "Netrunner light", "mercury-light": "Mercury light", forest: "Forest", "forest-light": "Forest light", ember: "Ember", "ember-light": "Ember light", rose: "Rose", "rose-light": "Rose light", iris: "Iris", "iris-light": "Iris light" };

/** Whether the story's own seed sets the theme or the colour vision; the toolbar then leaves that setting alone. */
const owns = { theme: false, vision: false };

/**
 * Writes the toolbar's pick into the store's settings, as the Settings page
 * would have saved it, so whatever reads the theme through `useDeck()` (the
 * provider marks, the terminal's colours, the theme picker) agrees with the
 * page. Light and Carbon are Default in light and dark mode; the others are
 * pinned. Side by side is one store, so it holds the page's theme, Carbon.
 */
function followToolbar(theme: string, vision: string): void {
  const { themeId, themeMode, colorVision, ...rest } = getState().settings;
  const wear = theme === SIDE_BY_SIDE ? PAIR[1] : theme;
  const next: Record<string, unknown> = { ...rest };
  if (owns.theme) Object.assign(next, themeId === undefined ? {} : { themeId }, themeMode === undefined ? {} : { themeMode });
  else if (wear === "light" || wear === "carbon") next.themeMode = wear === "light" ? "light" : "dark";
  else next.themeId = wear;
  if (owns.vision) {
    if (colorVision !== undefined) next.colorVision = colorVision;
  } else next.colorVision = vision;
  if (next.themeId === themeId && next.themeMode === themeMode && next.colorVision === colorVision) return;
  // A new object, never the start state's own: that one is every story's starting point.
  getState().settings = next;
  // Mounted readers hear of it after this render, not during it.
  queueMicrotask(() => updateStore({}));
}

const withTheme: Decorator = (Story, context) => {
  const theme = String(context.globals.theme ?? "carbon");
  const vision = String(context.globals.vision ?? "standard");
  const root = document.documentElement;
  // Dialogs and menus portal to <body>, so the page wears a theme even side by side.
  root.dataset.theme = theme === SIDE_BY_SIDE ? PAIR[1] : theme;
  root.dataset.vision = vision;
  followToolbar(theme, vision);
  if (theme !== SIDE_BY_SIDE) return <Story />;
  return (
    <div className="cs-sb-pair">
      {PAIR.map((t) => (
        <div key={t} className="cs-sb-half" data-theme={t} data-vision={vision}>
          <Story />
        </div>
      ))}
    </div>
  );
};

const preview: Preview = {
  decorators: [withTheme],
  beforeEach: ({ parameters }) => {
    const mocks = parameters as MockParameters;
    // Nothing a story read is remembered into the next.
    forgetAll();
    seedStore(mocks.store);
    const seeded = getState().settings;
    owns.theme = "themeId" in seeded || "themeMode" in seeded;
    owns.vision = "colorVision" in seeded;
    setBridgeMock(mocks.bridge);
  },
  globalTypes: {
    theme: {
      description: "The theme the window wears",
      toolbar: {
        title: "Theme",
        icon: "paintbrush",
        dynamicTitle: true,
        items: [...THEMES.map((t) => ({ value: t.key, title: themeTitle[t.key] ?? t.key })), { value: SIDE_BY_SIDE, title: "Light and dark, side by side" }],
      },
    },
    vision: {
      description: "Color vision",
      toolbar: { title: "Vision", icon: "eye", dynamicTitle: true, items: VISIONS.map((v) => ({ value: v, title: v })) },
    },
  },
  initialGlobals: { theme: "carbon", vision: "standard", backgrounds: { value: "frame" } },
  parameters: {
    layout: "padded",
    // The swatches are the theme's own tokens, so they follow the toolbar.
    backgrounds: {
      options: {
        frame: { name: "Window", value: "var(--cs-frame)" },
        surface: { name: "Surface", value: "var(--cs-surface)" },
        deep: { name: "Deep", value: "var(--cs-bg-deep)" },
      },
    },
    controls: { matchers: { color: /(background|color)$/i } },
    a11y: { test: "todo" },
  },
};

export default preview;
