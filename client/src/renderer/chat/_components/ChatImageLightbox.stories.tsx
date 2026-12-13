import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { brokenPicture, pictureStore, readFailing, readNever, readSamplePicture, samplePictures } from "../../../../.storybook/samples/chatImages.ts";
import { l10n } from "../../l10n.ts";
import { MAX_PREVIEW_BYTES } from "../_lib/images.ts";

const words = l10n.chatImages;
import { ChatImageLightbox, FailureCard } from "./ChatImageLightbox.tsx";

const reads = (read = readSamplePicture) => mocked({ store: pictureStore, bridge: { ask: { readChatImage: read } } });

/**
 * A message's pictures over the window, one at a time and fitted to it: the
 * name and "n of m" above, arrows (and the arrow keys) to step, wrapping;
 * Escape, close or a click off the picture puts it away. A picture it cannot
 * show is the whole failure: what, why, the path, and the OS's words.
 */
const meta = {
  title: "Chat/ChatImageLightbox",
  component: ChatImageLightbox,
  args: { images: samplePictures(4), initialIndex: 0, onClose: fn() },
  parameters: { layout: "fullscreen", ...reads() },
  decorators: [(Story) => <div style={{ height: "100vh" }}>{Story()}</div>],
} satisfies Meta<typeof ChatImageLightbox>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Several pictures: the arrows and keys step through them and wrap. */
export const Several: Story = {
  play: async ({ args }) => {
    const page = within(document.body);
    // Once it has faded in.
    await waitFor(() => expect(page.getByText(words.position(1, 4))).toBeVisible());
    await userEvent.keyboard("{ArrowLeft}");
    await expect(page.getByText(words.position(4, 4))).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: words.next }));
    await expect(page.getByText(words.position(1, 4))).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect(args.onClose).toHaveBeenCalled();
  },
};

/** One picture: no arrows, no counter. */
export const One: Story = { args: { images: samplePictures(1) } };

/** Opened on a later picture. */
export const OpenedOnThird: Story = { args: { initialIndex: 2 } };

/** While the engine reads it: a spinner. */
export const Loading: Story = { parameters: reads(readNever) };

/** The file went after the message was sent. */
export const Missing: Story = { args: { images: [brokenPicture("moved.png", "missing")] } };

/** Every failure, as the lightbox explains it. */
export const FailureCards: Story = {
  render: () => (
    <div style={{ display: "grid", gap: 16, padding: 24, background: "#111", justifyItems: "start" }}>
      <FailureCard path="/Users/sample/Desktop/moved.png" problem="missing" />
      <FailureCard path="/Users/sample/Desktop/locked.png" problem="denied" detail="Permission denied" />
      <FailureCard path="/Users/sample/Desktop/notes.png" problem="notImage" bytes={2048} />
      <FailureCard path="/Users/sample/Desktop/scan.png" problem="tooLarge" bytes={MAX_PREVIEW_BYTES * 2.5} />
      <FailureCard path="/Users/sample/Desktop/torn.png" problem="unreadable" />
      <FailureCard path="/Volumes/Backup/share/old.png" problem="unreadable" detail="Input/output error" />
    </div>
  ),
};

/** A read that fails as the picture opens: the card in its place. */
export const FailsOnRead: Story = {
  args: { images: samplePictures(2) },
  parameters: reads(readFailing("tooLarge", { bytes: 61 * 1024 * 1024 })),
  play: async () => {
    await waitFor(() => expect(within(document.body).getByText(words.tooLargeToPreview)).toBeVisible());
  },
};
