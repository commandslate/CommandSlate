import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { brokenPicture, pictureStore, readFailing, readNever, readSamplePicture, samplePicture, samplePictures } from "../../../../.storybook/samples/chatImages.ts";
import { l10n } from "../../l10n.ts";
import { MAX_PREVIEW_BYTES } from "../_lib/images.ts";

const words = l10n.chatImages;
import { ChatImageGallery } from "./ChatImageGallery.tsx";

const reads = (read = readSamplePicture) => mocked({ store: pictureStore, bridge: { ask: { readChatImage: read } } });

/**
 * The pictures an operator message was sent with, under its bubble: one
 * wide preview, or squares, two rows at most with the rest as "+N". Each is
 * read and scaled by the engine; one it cannot show says why. A click
 * opens the lightbox.
 */
const meta = {
  title: "Chat/ChatImageGallery",
  component: ChatImageGallery,
  decorators: [(Story) => <div style={{ maxWidth: 440, marginLeft: "auto" }}>{Story()}</div>],
  args: { images: samplePictures(3), align: "right" },
  argTypes: { align: { control: "inline-radio", options: [undefined, "right"] } },
  parameters: reads(),
} satisfies Meta<typeof ChatImageGallery>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A few pictures: squares, cropped to cover. */
export const Several: Story = {
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelectorAll('[data-state="ready"] img')).toHaveLength(3));
  },
};

/** One picture gets the wider preview. */
export const One: Story = { args: { images: [samplePicture("login-expired.png", 12)] } };

/** Past eight, the last tile covers the rest with "+N" and opens on the first one hidden. */
export const Overflow: Story = {
  args: { images: samplePictures(11) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText("+3"));
    const page = within(document.body);
    await waitFor(() => expect(page.getByText(words.position(9, 11))).toBeVisible());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  },
};

/** While the engine reads, each tile is a quiet box. */
export const Loading: Story = { parameters: reads(readNever) };

/** Every failure the probe tells apart: its mark and headline on the tile. */
export const Failures: Story = {
  args: {
    images: [
      brokenPicture("moved.png", "missing"),
      brokenPicture("locked.png", "denied", { detail: "Permission denied" }),
      brokenPicture("notes.png", "notImage", { bytes: 2048 }),
      brokenPicture("scan.png", "tooLarge", { bytes: MAX_PREVIEW_BYTES * 2 }),
      brokenPicture("torn.png", "unreadable"),
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    for (const text of [words.fileNotFound, words.permissionDenied, words.notASupportedImage, words.tooLargeToPreview, words.couldNotReadTheFile]) {
      await expect(canvas.getByText(text)).toBeVisible();
    }
  },
};

/** A file that changed after its probe: the read says so, and the tile turns. */
export const FailsOnRead: Story = {
  args: { images: [samplePicture("changed.png", 140)] },
  parameters: reads(readFailing("unreadable")),
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(words.couldNotReadTheFile)).toBeVisible();
  },
};

/** Pictures that draw beside one that does not. */
export const Mixed: Story = { args: { images: [...samplePictures(2), brokenPicture("deleted-later.png", "missing"), samplePicture("after.png", 300)] } };

/** Nothing to show: nothing is drawn. */
export const Empty: Story = { args: { images: [] } };
