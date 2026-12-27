import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import type { StashedPrompt } from "../../../shared/bridge.ts";
import { l10n } from "../../l10n.ts";
import { StashMenu } from "./StashMenu.tsx";

const prompt = (id: string, text: string, over: Partial<StashedPrompt> = {}): StashedPrompt => ({ id, at: Date.now() - 3_600_000, text, files: [], quotes: [], refs: [], ...over });

const meta: Meta<typeof StashMenu> = {
  title: "Chat/StashMenu",
  component: StashMenu,
  decorators: [
    (Story) => (
      <div style={{ paddingBlockStart: 420, display: "flex", justifyContent: "flex-end" }}>
        <Story />
      </div>
    ),
  ],
  args: { prompts: [], canStash: true, chord: "Ctrl+S", refuses: () => null, onStash: fn(), onRestore: fn(), onRemove: fn(async () => true), openRequests: 0 },
};
export default meta;
type Story = StoryObj<typeof StashMenu>;

export const Empty: Story = {
  args: { canStash: false },
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector("[data-action=stash-menu]")!);
    await expect(within(document.body).getByText(l10n.stash.none)).toBeVisible();
  },
};

/** One with files, one of them gone, and one this box cannot take. */
export const Several: Story = {
  args: {
    prompts: [
      prompt("a", "Compare the two checkout flows.\n\nStart with the address step, then the payment step.", { from: "Checkout flow", files: ["/tmp/address.png", "/tmp/payment.png"], missing: ["/tmp/payment.png"] }),
      prompt("b", "Ask the other thread what it decided", { refs: [{ threadId: "t-1", title: "Rate limits" }] }),
    ],
    refuses: (each) => (each.id === "b" ? l10n.stash.noThreads : null),
  },
  play: async ({ canvasElement, args }) => {
    await userEvent.click(canvasElement.querySelector("[data-action=stash-menu]")!);
    await expect(document.querySelector('[data-stashed="b"] [data-action=stash-restore]')).toBeDisabled();
    await userEvent.click(document.querySelector('[data-stashed="a"] summary')!);
    await expect(document.querySelector('[data-stashed="a"] [data-part=stash-preview]')).toBeVisible();
    await userEvent.click(document.querySelector('[data-stashed="a"] [data-action=stash-restore]')!);
    await expect(args.onRestore).toHaveBeenCalled();
    await userEvent.click(canvasElement.querySelector("[data-action=stash-menu]")!);
  },
};
