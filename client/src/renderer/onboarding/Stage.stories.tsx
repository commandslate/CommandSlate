import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { windowFrame } from "../../../.storybook/samples/hub.tsx";
import { l10n } from "../l10n.ts";
import { Button } from "../ui/Button.tsx";
import { Note } from "../ui/Text.tsx";
import { Stage, StageBody, StageFoot } from "./Stage.tsx";

const foot = (
  <StageFoot note={l10n.permissionsDoneCount(1, 3)}>
    <Button size="large" variant="subtle" onClick={fn()}>
      {l10n.permissionsSetUpAll}
    </Button>
    <Button size="large" variant="primary" onClick={fn()}>
      {l10n.permissionsContinue}
    </Button>
  </StageFoot>
);

const body = (
  <StageBody>
    <Note>{l10n.permissionsLaterNote}</Note>
  </StageBody>
);

const meta = {
  title: "Onboarding/Stage",
  component: Stage,
  args: { eyebrow: l10n.permissionsEyebrow, title: l10n.permissionsTitle, subtitle: l10n.permissionsSubtitle, children: body },
  argTypes: {
    eyebrow: { control: "text" },
    title: { control: "text" },
    subtitle: { control: "text" },
    note: { control: "text" },
    children: { control: false },
    foot: { control: false },
  },
  decorators: [windowFrame],
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Stage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The mark, the heading and one card with padded content. */
export const Default: Story = {};

/** With a foot under the card's rule: a count at the left, the buttons at the right. */
export const WithFoot: Story = { args: { foot } };

/** With the quiet note under the card. */
export const WithNote: Story = { args: { foot, note: l10n.permissionsLaterNote } };

/** The welcome screen's first step's words. */
export const Welcome: Story = { args: { eyebrow: l10n.welcomeEyebrow, title: l10n.spaceSetup.nameTitle, subtitle: l10n.spaceSetup.nameSubtitle } };

/** Words long enough to wrap the heading and the subtitle. */
export const LongText: Story = {
  args: {
    title: "A heading long enough that it has to wrap onto a second line in the column",
    subtitle: Array.from({ length: 4 }, () => l10n.permissionsSubtitle).join(" "),
    foot,
    note: l10n.permissionsLaterNote,
  },
};

/** StageFoot alone, with no note. */
export const FootWithoutNote: Story = {
  args: {
    foot: (
      <StageFoot>
        <Button size="large" variant="primary" onClick={fn()}>
          {l10n.permissionsContinue}
        </Button>
      </StageFoot>
    ),
  },
};
