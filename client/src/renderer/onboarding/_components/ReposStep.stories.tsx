import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { WORKSPACES_ROOT, windowFrame } from "../../../../.storybook/samples/hub.tsx";
import { l10n } from "../../l10n.ts";
import type { SpaceRepo } from "../../store.ts";
import { ReposStep } from "./ReposStep.tsx";

const repo = (name: string, git = true, chosen = git): SpaceRepo => ({ path: `${WORKSPACES_ROOT}/acme/${name}`, name, git, linked: false, chosen });
const FOUND = [repo("acme-api"), repo("acme-web"), repo("acme-mobile"), repo("design-notes", false)];

/** New project's confirm screen, its code: the repos found or cloned, each with a switch. */
const meta = {
  title: "Onboarding/Steps/2 ReposStep",
  component: ReposStep,
  args: {
    name: "Acme",
    found: true,
    repos: FOUND,
    clones: [],
    cloned: [],
    busy: null,
    refused: null,
    onToggle: fn(),
    onAll: fn(),
    onAddFolder: fn(),
    onClone: fn(),
    onDismiss: fn(),
  },
  argTypes: { busy: { control: "text" }, refused: { control: "text" }, repos: { control: false } },
  decorators: [
    windowFrame,
    (Story) => (
      <div style={{ width: 616, margin: "48px auto", padding: 32, borderRadius: 22, background: "var(--cs-surface-overlay)", border: "1px solid var(--cs-border)" }}>
        <Story />
      </div>
    ),
  ],
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ReposStep>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A folder of repos opened: its repos switched on, a plain folder off. */
export const Found: Story = {};

/** Started blank: no code yet. */
export const Empty: Story = { args: { repos: [], found: false } };

/** A repo cloning in its row, beside one already cloned. */
export const Cloning: Story = {
  args: {
    found: false,
    repos: [repo("billing")],
    cloned: [`${WORKSPACES_ROOT}/acme/billing`],
    clones: [{ url: "https://github.com/acme/rate-limiter", name: "rate-limiter" }],
  },
};

/** A clone that failed, with why in its title. */
export const CloneFailed: Story = {
  args: { found: false, repos: [], clones: [{ url: "https://github.com/acme/gone", name: "gone", error: "Repository not found." }] },
};

/** Moving a folder in. */
export const Busy: Story = { args: { busy: l10n.moveIn.moving("acme-api", "Acme") } };

/** A folder that could not be taken. */
export const Refused: Story = { args: { refused: l10n.newSpace.allTaken } };

/** More repos than fit: the list scrolls. */
export const Many: Story = { args: { repos: Array.from({ length: 14 }, (_, i) => repo(`service-${String(i + 1).padStart(2, "0")}`)) } };
