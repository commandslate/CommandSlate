import type { Meta, StoryObj } from "@storybook/react-vite";
import { ExternalLink } from "lucide-react";
import { userEvent } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import type { OpenInApp } from "../../shared/bridge.ts";
import { l10n } from "../l10n.ts";
import { IconButton } from "../ui/IconButton.tsx";
import { useStore } from "../store.ts";
import { Menu } from "../ui/Menu.tsx";
import { openInItems } from "./OpenInItems.tsx";

/** A plain tile standing in for an app's own icon, which the OS hands over as a data URL. */
const tile = (fill: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${fill}"/></svg>`)}`;

const APPS: OpenInApp[] = [
  { id: "vscode", label: "Visual Studio Code", kind: "editor", icon: tile("#2f80ed") },
  { id: "zed", label: "Zed", kind: "editor", icon: tile("#6b7280") },
  { id: "sublime", label: "Sublime Text", kind: "editor" },
  { id: "ghostty", label: "Ghostty", kind: "terminal", icon: tile("#111827") },
  { id: "finder", label: "Finder", kind: "files", icon: tile("#38bdf8") },
];

const PATH = "/Users/sample/Workspaces/acme/acme-api/src/middleware/rate_limit.rs";

/** The rows in the menu they live in, as a file tab's Open in button hangs them. */
function OpenInItems(props: { paths: string[]; file?: boolean }) {
  const apps = useStore((s) => s.openInApps);
  return (
    <Menu
      trigger={(open, toggle) => (
        <IconButton title={l10n.openInMenu} aria-haspopup="menu" aria-expanded={open} data-action="open-in" onClick={toggle}>
          <ExternalLink size={14} />
        </IconButton>
      )}
    >
      {(close) => openInItems({ apps, paths: props.paths, file: props.file, done: close })}
    </Menu>
  );
}

const open = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const trigger = canvasElement.querySelector<HTMLButtonElement>('[data-action="open-in"]');
  if (trigger) await userEvent.click(trigger);
};

const meta = {
  title: "OpenIn/OpenInItems",
  component: OpenInItems,
  parameters: mocked({ store: { openInApps: APPS }, bridge: { methods: { openIn: async () => true } } }),
  args: { paths: [PATH], file: true },
  argTypes: { paths: { control: "object" }, file: { control: "boolean" } },
  play: open,
} satisfies Meta<typeof OpenInItems>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A file: each editor, then the OS's default app. An app without an icon gets the generic mark. */
export const ForAFile: Story = {};

/** A checkout: the editors and the terminal, no default app; the file manager has its own row elsewhere. */
export const ForACheckout: Story = { args: { paths: ["/Users/sample/Workspaces/acme/acme-api"], file: false } };

/** No editor found on this machine: a file still offers its default app. */
export const NoApps: Story = { parameters: mocked({ store: { openInApps: [] } }) };

/** A checkout on a machine with no editor or terminal found: the menu is empty. */
export const CheckoutNoApps: Story = { args: { paths: ["/Users/sample/Workspaces/acme/acme-api"], file: false }, parameters: mocked({ store: { openInApps: [] } }) };
