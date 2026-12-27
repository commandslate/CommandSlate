import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { AddressBar } from "./AddressBar.tsx";

const meta = {
  title: "Browser/AddressBar",
  component: AddressBar,
  args: {
    url: "http://localhost:5173/settings",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    onGo: fn(),
    onBack: fn(),
    onForward: fn(),
    onReload: fn(),
    page: { onScreenshot: fn(), onHardReload: fn(), onDevTools: fn() },
    onClearCookies: fn(),
    onClearCache: fn(),
  },
  argTypes: {
    url: { control: "text" },
    loading: { control: "boolean" },
    canGoBack: { control: "boolean" },
    canGoForward: { control: "boolean" },
  },
  decorators: [
    (Story) => (
      <div style={{ width: 520, background: "var(--cs-surface)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AddressBar>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A page that has loaded, nothing behind or ahead of it. */
export const Default: Story = {};

/** No page yet: reload, the screenshot and the page's menu items are off, and the field shows its placeholder. */
export const Empty: Story = { args: { url: "", page: undefined } };

/** Loading: reload turns into stop. */
export const Loading: Story = { args: { loading: true } };

/** Somewhere in the history: back and forward are both on. */
export const WithHistory: Story = { args: { canGoBack: true, canGoForward: true, url: "https://docs.example.com/guides/rate-limits" } };

/** An address longer than the field scrolls inside it. */
export const LongAddress: Story = {
  args: { canGoBack: true, url: "https://docs.example.com/reference/api/v2/keys/rate-limits?section=headers&tab=retry-after&utm_source=storybook#the-retry-after-header" },
};

/** Beside a chat: something on the page can be pointed at for it. */
export const Pick: Story = { args: { pick: { on: false, onToggle: fn() } } };

/** Pointing: the button is held down until a pick or Escape. */
export const Picking: Story = { args: { pick: { on: true, onToggle: fn() } } };

/** With the Sizes switch, off: the page shows at one size. */
export const SizesOff: Story = { args: { sizes: { on: false, onToggle: fn() } } };

/** The Sizes switch on: the page is on the Sizes canvas at several device sizes. */
export const SizesOn: Story = { args: { sizes: { on: true, onToggle: fn() } } };

/** A narrow deck column. */
export const Narrow: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 260 }}>
        <Story />
      </div>
    ),
  ],
};
