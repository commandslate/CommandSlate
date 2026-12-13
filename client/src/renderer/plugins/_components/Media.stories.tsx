import type { Meta, StoryObj } from "@storybook/react-vite";

import { MEDIA_COMPONENTS, PluginSurface, SAMPLE_IMAGE } from "../../../../.storybook/samples/plugins.tsx";

/**
 * The deck catalog's media (Image, Video, AudioPlayer) on a strict
 * deck-catalog surface. Pictures come from the story server itself; clips
 * name URLs that only load on play, so nothing here reaches the network
 * unless play is pressed.
 */
const meta = {
  title: "Plugins/Media",
  component: PluginSurface,
  args: { components: MEDIA_COMPONENTS, dataModel: {} },
  argTypes: {
    components: { control: "object", description: "The A2UI v1.0 component list; a media URL loads only when it is https." },
    dataModel: { control: "object" },
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof PluginSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Everything: each Image size, a picture that is not there, one refused for its URL, a clip, a track, and both refused. */
export const Reel: Story = {};

/** Each Image variant, from icon to header. */
export const ImageVariants: Story = {
  args: {
    components: [
      { id: "root", component: "Column", children: ["header", "row", "large"] },
      { id: "header", component: "Image", url: SAMPLE_IMAGE, variant: "header", description: "Header" },
      { id: "row", component: "Row", children: ["icon", "avatar", "small", "medium"], align: "center" },
      ...["icon", "avatar", "smallFeature", "mediumFeature"].map((variant, i) => ({ id: ["icon", "avatar", "small", "medium"][i]!, component: "Image", url: SAMPLE_IMAGE, variant, description: variant })),
      { id: "large", component: "Image", url: SAMPLE_IMAGE, variant: "largeFeature", description: "Large feature" },
    ],
  },
};

/** Each fit, in a small square. */
export const ImageFits: Story = {
  args: {
    components: [
      { id: "root", component: "Row", children: ["contain", "cover", "fill", "none", "scaleDown"], align: "center" },
      ...["contain", "cover", "fill", "none", "scaleDown"].map((fit) => ({ id: fit, component: "Image", url: SAMPLE_IMAGE, variant: "smallFeature", fit, description: fit })),
    ],
  },
};

/** A picture that fails to load, one bound to an empty path, and one that is not https: each the missing mark. */
export const ImageMissing: Story = {
  args: {
    components: [
      { id: "root", component: "Row", children: ["gone", "unbound", "ftp"], align: "center" },
      { id: "gone", component: "Image", url: new URL("/sample-missing.png", window.location.href).href, variant: "smallFeature", description: "Not there" },
      { id: "unbound", component: "Image", url: { "@path": "/shot" }, variant: "smallFeature", description: "Unbound" },
      { id: "ftp", component: "Image", url: "ftp://files.example.com/shot.png", variant: "smallFeature", description: "Not http" },
    ],
  },
};

/** A Video waiting for play, with its poster. */
export const VideoWithPoster: Story = {
  args: { components: [{ id: "root", component: "Video", url: "https://media.example.com/release-walkthrough.mp4", posterUrl: SAMPLE_IMAGE }] },
};

/** A Video whose URL is not https: it says it can't be played here. */
export const VideoRefused: Story = {
  args: { components: [{ id: "root", component: "Video", url: "file:///Users/sample/Movies/walkthrough.mp4" }] },
};

/** An AudioPlayer with its title, waiting for play. */
export const Audio: Story = {
  args: { components: [{ id: "root", component: "AudioPlayer", url: "https://media.example.com/standup.mp3", description: "Monday stand-up" }] },
};

/** An AudioPlayer whose URL is not http. */
export const AudioRefused: Story = {
  args: { components: [{ id: "root", component: "AudioPlayer", url: "data:audio/mp3;base64,AAAA", description: "Monday stand-up" }] },
};
