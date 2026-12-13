import type { Meta, StoryObj } from "@storybook/react-vite";
import { fireEvent } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { deckStrip, explorerOf, THREAD_ID, threadStore } from "../../../../.storybook/samples/deck.tsx";
import { NO_EXPLORER, useStore } from "../../store.ts";
import { FileTabs } from "./FileTabs.tsx";

const OPEN = [
  { repo: "acme-api", path: "README.md" },
  { repo: "acme-api", path: "src/server.ts" },
  { repo: "acme-api", path: "package.json" },
  { repo: "acme-web", path: "src/App.tsx" },
];

const meta = {
  title: "Explorer/FileTabs",
  component: FileTabs,
  decorators: [deckStrip(520, { padding: 0 })],
  args: { explorer: explorerOf({ open: OPEN, active: "acme-api/src/server.ts", tree: true }) },
  argTypes: { explorer: { control: "object" } },
  parameters: { layout: "centered", ...mocked({ store: threadStore() }) },
} satisfies Meta<typeof FileTabs>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Four files open, server.ts in front, the tree shown. */
export const Default: Story = {};

/** The tree hidden: its button reads Show. */
export const TreeHidden: Story = { args: { explorer: explorerOf({ open: OPEN, active: "acme-api/README.md", tree: false }) } };

/** One file. */
export const OneFile: Story = { args: { explorer: explorerOf({ open: [OPEN[1]!], active: "acme-api/src/server.ts" }) } };

/** More files than the strip has room for, some with long names. */
export const Overflow: Story = {
  decorators: [deckStrip(360, { padding: 0 })],
  args: {
    explorer: explorerOf({
      open: [
        ...OPEN,
        { repo: "acme-web", path: "src/components/RateLimitBanner.tsx" },
        { repo: "acme-api", path: "docs/an-unusually-long-document-name-about-rate-limits.md" },
        { repo: "acme-api", path: "test/bucket.test.ts" },
      ],
      active: "acme-api/docs/an-unusually-long-document-name-about-rate-limits.md",
    }),
  },
};

/** A right click on a tab: close it, the others, the ones after it, or all. */
export const TabMenuOpen: Story = {
  play: async ({ canvasElement }) => {
    const tab = canvasElement.querySelector<HTMLElement>('[data-file-tab="acme-api/src/server.ts"]');
    if (tab) fireEvent.contextMenu(tab, { clientX: tab.getBoundingClientRect().left + 20, clientY: tab.getBoundingClientRect().bottom });
  },
};

/** The tabs as the store holds them: select, close, the menu and the tree button all work. */
export const Live: Story = {
  parameters: { controls: { disable: true }, ...mocked({ store: threadStore({ explorers: { [THREAD_ID]: explorerOf({ open: OPEN, active: "acme-api/src/server.ts" }) } }) }) },
  render: function Live() {
    const explorer = useStore((s) => s.explorers[THREAD_ID]) ?? NO_EXPLORER;
    return <FileTabs explorer={explorer} />;
  },
};
