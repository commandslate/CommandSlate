import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { pictureStore, readSamplePicture, samplePicture } from "../../../../.storybook/samples/chatImages.ts";
import { FileChips } from "./FileChips.tsx";

const FILES = ["/Users/sample/Desktop/login-expired.png", "/Users/sample/code/acme-web/app/login/page.tsx", "/Users/sample/Documents/notes.md"];

const meta = {
  title: "Chat/FileChips",
  component: FileChips,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { files: FILES },
  argTypes: { align: { control: "inline-radio", options: [undefined, "right"] }, onRemove: { control: false }, thumbnails: { control: "boolean" } },
} satisfies Meta<typeof FileChips>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A sent turn's files: a picture mark for images, a page for the rest. */
export const Default: Story = {};

/** As a user message lays them, against the right edge. */
export const AlignedRight: Story = { args: { align: "right" } };

/** In the composer, each chip can be taken off. */
export const Removable: Story = { args: { onRemove: fn() } };

/** Long names cut short; the whole path is the tooltip. */
export const LongNames: Story = {
  args: {
    files: ["/Users/sample/Desktop/Screenshot 2026-11-27 at 14.32.07 showing the expired session banner.png", "/Users/sample/code/acme-api/src/integrations/identity-provider/refresh-token-rotation-handler.ts"],
    onRemove: fn(),
  },
};

/** Many files wrap onto more rows. */
export const Many: Story = { args: { files: Array.from({ length: 9 }, (_, i) => `/Users/sample/Desktop/capture-${i + 1}.${i % 2 ? "png" : "log"}`) } };

/** In the composer: the larger chip, a picture showing itself (read through the engine) and any other file its mark. */
export const Thumbnails: Story = {
  args: { files: [samplePicture("login-expired.png", 12).path, "/Users/sample/code/acme-web/app/login/page.tsx", samplePicture("banner.png", 200).path], thumbnails: true, onRemove: fn() },
  parameters: mocked({ store: pictureStore, bridge: { ask: { readChatImage: readSamplePicture } } }),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelectorAll('[data-thumb="ready"]')).toHaveLength(2));
  },
};

/** A picture that went between picking and sending: a broken mark in its place. */
export const ThumbnailGone: Story = {
  args: { files: ["/Users/sample/Desktop/deleted.png"], thumbnails: true, onRemove: fn() },
  parameters: mocked({ store: pictureStore, bridge: { ask: { readChatImage: readSamplePicture } } }),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('[data-thumb="failed"]')).not.toBeNull());
  },
};

/** No files: nothing is drawn. */
export const Empty: Story = { args: { files: [] } };
