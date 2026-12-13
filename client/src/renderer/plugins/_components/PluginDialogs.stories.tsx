import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, fn, userEvent, waitFor, within } from "storybook/test";

import { l10n } from "../../l10n.ts";
import { putPlugins } from "../_lib/plugins.ts";
import type { DialogPrompt } from "../_lib/prompts.ts";
import { PluginDialog, PluginPrompt } from "./PluginDialogs.tsx";

const SURFACE = "~dialog-d1";

/** The form a plugin asked for, as cs.ui.dialog draws it: page catalog components in the app's dialog. */
const FORM = [
  { id: "root", component: "Column", children: ["intro", "title", "team"] },
  { id: "intro", component: "Text", text: "Files the ticket in the team's tracker." },
  { id: "title", component: "TextField", label: "Title", value: { "@path": "/title" } },
  { id: "team", component: "ChoicePicker", label: "Team", options: [{ label: "Web", value: "web" }, { label: "API", value: "api" }], value: { "@path": "/team" } },
];

/** The dialog's surface in the plugin store, as the runtime puts it there before the dialog opens. */
const withSurface: Decorator = (Story) => {
  putPlugins({ surfaces: { [`tickets/${SURFACE}`]: { components: Object.fromEntries(FORM.map((c) => [c.id, c])), version: 1, data: { title: "Login loops on expired session", team: ["web"] }, dataVersion: 1 } } });
  return <Story />;
};

const prompt: DialogPrompt = { kind: "dialog", plugin: "Tickets", pluginId: "tickets", surface: SURFACE, title: "New ticket", submitLabel: "File it", size: "medium", actions: [{ name: "draft", label: "Save as draft" }] };

/** A plugin's form dialog: its title, its components, the plugin named in the foot, Cancel, its own action, and its submit. Esc cancels. */
const meta = {
  title: "Plugins/PluginDialog",
  component: PluginDialog,
  decorators: [withSurface],
  args: { prompt, onDone: fn() },
} satisfies Meta<typeof PluginDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Open, filled with the data the plugin gave it. */
export const Form: Story = {};

/** Submit closes it with what the form holds. */
export const Submitted: Story = {
  play: async ({ args }) => {
    const dialog = within(document.body).getByRole("dialog");
    await expect(within(dialog).getByText(l10n.plugins.points.from("Tickets"))).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "File it" }));
    await waitFor(() => expect(args.onDone).toHaveBeenCalledWith({ action: "submit", data: { title: "Login loops on expired session", team: ["web"] } }));
  },
};

/** Esc cancels it. */
export const Cancelled: Story = {
  play: async ({ args }) => {
    fireEvent.keyDown(within(document.body).getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(args.onDone).toHaveBeenCalledWith(expect.objectContaining({ action: "cancel" })));
  },
};

/** cs.ui.prompt: one line asked in the app's dialog. */
export const Prompt: StoryObj<typeof PluginPrompt> = {
  render: (args) => <PluginPrompt {...args} />,
  args: { plugin: "Tickets", title: "Rename the ticket", label: "Title", value: "Login loops", multiline: false, onDone: fn() },
  play: async ({ args }) => {
    const field = within(document.body).getByRole("textbox");
    await userEvent.type(field, " on expiry{Enter}");
    await waitFor(() => expect(args.onDone).toHaveBeenCalledWith("Login loops on expiry"));
  },
};
