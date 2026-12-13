import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { WORKSPACES_ROOT, windowFrame } from "../../../../.storybook/samples/hub.tsx";
import { l10n } from "../../l10n.ts";
import type { SpaceRepo } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Stage, StageBody, StageFoot } from "../Stage.tsx";
import { ReposStep } from "./ReposStep.tsx";

const repo = (name: string, git = true, chosen = git): SpaceRepo => ({ path: `${WORKSPACES_ROOT}/acme/${name}`, name, git, linked: false, chosen });
const FOUND = [repo("acme-api"), repo("acme-web"), repo("acme-mobile"), repo("design-notes", false)];

const meta = {
  title: "Onboarding/Steps/2 ReposStep",
  component: ReposStep,
  args: { name: "Acme", repos: FOUND, busy: null, refused: null, over: false, pasteKey: "⌘V", onToggle: fn(), onChoose: fn(), onClone: fn() },
  argTypes: { busy: { control: "text" }, refused: { control: "text" }, repos: { control: false } },
  decorators: [
    windowFrame,
    (Story, { args }) => (
      <Stage
        eyebrow={l10n.welcomeEyebrow}
        title={l10n.spaceSetup.reposTitle(args.name)}
        subtitle={l10n.spaceSetup.reposSubtitle(args.name)}
        foot={
          <StageFoot note={l10n.spaceSetup.repoCount(args.repos.filter((r) => r.chosen).length)}>
            <Button size="large">{l10n.spaceSetup.back}</Button>
            <Button size="large" variant="quiet">
              {l10n.spaceSetup.addLater}
            </Button>
            <Button size="large" variant="primary">
              {l10n.spaceSetup.next}
            </Button>
          </StageFoot>
        }
      >
        <StageBody>
          <Story />
        </StageBody>
      </Stage>
    ),
  ],
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ReposStep>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Its folder was there already: the git repos in it ticked, a plain folder left out. */
export const Found: Story = {};

/** A new space with nothing in its folder yet. */
export const Empty: Story = { args: { repos: [] } };

/** Reading its folder, or moving a folder in. */
export const Busy: Story = { args: { busy: l10n.moveIn.moving("acme-api", "Acme") } };

/** A folder is dragged over the window. */
export const DraggedOver: Story = { args: { over: true } };

/** A folder that could not be taken. */
export const Refused: Story = { args: { refused: l10n.newSpace.allTaken } };

/** More repos than the card shows: the list scrolls inside it. */
export const Many: Story = { args: { repos: Array.from({ length: 14 }, (_, i) => repo(`service-${String(i + 1).padStart(2, "0")}`)) } };
