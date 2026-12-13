import type { Meta, StoryObj } from "@storybook/react-vite";

import { l10n } from "../l10n.ts";
import { Button } from "./Button.tsx";
import { Eyebrow } from "./Eyebrow.tsx";
import { Note, Refusal, Spacer } from "./Text.tsx";

const meta = {
  title: "UI/Text",
  component: Note,
  subcomponents: { Refusal, Spacer },
  args: { children: l10n.settingsWorkspaceNoWorkspace },
  argTypes: { children: { control: "text" } },
  decorators: [
    (Story) => (
      <div style={{ width: 420 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Note>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Note: a quiet line inside a list. */
export const NoteLine: Story = {};

export const NoteLoading: Story = { args: { children: l10n.settingsWorkspaceLoading } };

/** Refusal: what the engine said when it refused, in its own words. */
export const RefusalLine: Story = {
  args: { children: "feature/sample is not a branch of this repo." },
  render: (args) => <Refusal>{args.children}</Refusal>,
};

/** A long refusal wraps. */
export const LongRefusal: Story = {
  args: { children: "Couldn't reach the service - your text is still here, try again in a moment." },
  render: (args) => <Refusal>{args.children}</Refusal>,
};

/** Spacer: takes a row's slack, pushing what follows to the far end. */
export const SpacerInARow: Story = {
  parameters: { controls: { disable: true } },
  render: () => (
    <div style={{ display: "flex", alignItems: "center", gap: 8, padding: 8, border: "1px dashed var(--cs-border)", borderRadius: 6 }}>
      <Eyebrow>{l10n.workspacesHeading}</Eyebrow>
      <Spacer />
      <Button variant="quiet">{l10n.cancel}</Button>
      <Button variant="primary">{l10n.save}</Button>
    </div>
  ),
};
