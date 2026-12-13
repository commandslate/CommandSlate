import type { Meta, StoryObj } from "@storybook/react-vite";

import { Browser } from "./Browser.tsx";

/** Where the Browser keeps its page (browser/_lib/tabs.ts), and where an older one kept it: no thread is open here, so its owner is `thread:`. */
const KEPT = ["cs.browser.tabs.thread:", "cs.browser.url.thread:"];

/**
 * The Browser's page is an Electron `<webview>`, which loads nothing here and
 * has none of its methods, so only the Browser with no page is shown: the
 * address bar over its empty state. Typing an address and pressing Enter
 * mounts the webview, which fails outside Electron; the address bar's own
 * stories cover its states.
 */
const meta = {
  title: "Browser/Browser",
  component: Browser,
  parameters: { layout: "fullscreen" },
  // A page kept from an earlier visit would mount the webview, so the story starts with none and puts it back after.
  beforeEach: () => {
    const kept = KEPT.map((key) => [key, localStorage.getItem(key)] as const);
    KEPT.forEach((key) => localStorage.removeItem(key));
    return () => {
      for (const [key, value] of kept) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    };
  },
  decorators: [
    (Story) => (
      <div style={{ display: "flex", flexDirection: "column", height: 420, width: 520, background: "var(--cs-surface)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Browser>;

export default meta;
type Story = StoryObj<typeof meta>;

/** No page yet: the address bar and the Browser's empty state. */
export const Empty: Story = {};
