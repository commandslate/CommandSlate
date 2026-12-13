import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { mocked, SAMPLE_MACHINE } from "../../../.storybook/mocks/index.ts";
import { PERMISSION_STEPS } from "../store.ts";
import { PermissionRow } from "./PermissionRow.tsx";

const recommended = "/Users/sample/Developer";

const meta = {
  title: "Onboarding/PermissionRow",
  component: PermissionRow,
  args: { step: "notifications", busy: false, onSetUp: fn(), onUseRecommended: fn(), onSkip: fn() },
  argTypes: {
    step: { control: "select", options: PERMISSION_STEPS },
    outcome: { control: "select", options: [undefined, "allowed", "declined", "skipped", "notNeeded"] },
    busy: { control: "boolean" },
    repos: { control: "object" },
  },
  // The paths read with `~` once the machine's home is known.
  parameters: mocked({ store: { machine: SAMPLE_MACHINE } }),
  decorators: [(Story) => <div style={{ maxWidth: 640 }}><Story /></div>],
} satisfies Meta<typeof PermissionRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Not asked yet: Not now and Set up. */
export const Unasked: Story = {};

export const LocalNetwork: Story = { args: { step: "localNetwork" } };

export const Keychain: Story = { args: { step: "keychain" } };

/** Allowed: settled, with the check. */
export const Allowed: Story = { args: { outcome: "allowed" } };

/** Declined: Try again, and where to turn it on. */
export const Declined: Story = { args: { outcome: "declined" } };

/** Skipped: it says so, and Set up stays. */
export const Skipped: Story = { args: { outcome: "skipped" } };

/** Another step is being asked about, so every button waits. */
export const Busy: Story = { args: { busy: true } };

/** The repos folder, with a recommended folder that is already there. */
export const ReposRecommended: Story = { args: { step: "reposFolder", repos: { recommended, recommendedExists: true } } };

/** The recommended folder would be made. */
export const ReposRecommendedNew: Story = { args: { step: "reposFolder", repos: { recommended, recommendedExists: false } } };

/** No recommendation: Choose folder alone. */
export const ReposNoRecommendation: Story = { args: { step: "reposFolder", repos: { recommended: "", recommendedExists: false } } };

/** A folder was chosen, and shows under the words. */
export const ReposChosen: Story = {
  args: { step: "reposFolder", outcome: "allowed", repos: { recommended, recommendedExists: true, chosen: "/Users/sample/Code" } },
};

/** Every step and outcome, stacked as the screen shows them. */
export const Matrix: Story = {
  parameters: { controls: { disable: true } },
  render: (args) => (
    <div style={{ display: "grid", gap: 12 }}>
      {(["notifications", "localNetwork"] as const).flatMap((step) =>
        ([undefined, "allowed", "declined", "skipped"] as const).map((outcome) => <PermissionRow key={`${step}-${outcome}`} {...args} step={step} outcome={outcome} />),
      )}
      <PermissionRow {...args} step="reposFolder" repos={{ recommended, recommendedExists: true }} />
    </div>
  ),
};
