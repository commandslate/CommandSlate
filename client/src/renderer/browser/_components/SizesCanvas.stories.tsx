import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

import { addFrame, boundsOf, defaultFrames, fitView, inView, layoutFrames, parseSizes, removeFrame, type FrameList, type View } from "../_lib/sizes.ts";
import { SizeFrame } from "./SizeFrame.tsx";
import { SizesCanvas } from "./SizesCanvas.tsx";
import { SIZES_STORY_PAGE } from "./sizesStoryPage.ts";
import { SizesToolbar } from "./SizesToolbar.tsx";

/** The canvas as the Browser has it, with iframes standing in for its webviews. */
function Explorer({ start }: { start: FrameList }) {
  const [list, setList] = useState(start);
  const [view, setView] = useState<View>({ x: 32, y: 32, zoom: 0.25 });
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [scrollSync, setScrollSync] = useState(false);
  const [fitted, setFitted] = useState(false);
  const placed = layoutFrames(list.frames);
  const fit = (at = size) => setView(fitView(boundsOf(placed), at.width, at.height));
  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--cs-surface)" }}>
      <SizesToolbar
        zoom={view.zoom}
        count={list.frames.length}
        scrollSync={scrollSync}
        onZoomIn={() => setView({ ...view, zoom: Math.min(2, view.zoom * 1.25) })}
        onZoomOut={() => setView({ ...view, zoom: Math.max(0.05, view.zoom / 1.25) })}
        onFit={() => fit()}
        onScrollSync={setScrollSync}
        onAdd={(s) => {
          const added = addFrame(list, s);
          if ("error" in added) return added.error;
          setList(added.list);
          return null;
        }}
      />
      <SizesCanvas
        view={view}
        onView={setView}
        onSize={(s) => {
          setSize(s);
          if (!fitted && s.width > 0) {
            setFitted(true);
            fit(s);
          }
        }}
      >
        {placed.map((p) => (
          <SizeFrame
            key={p.id}
            frame={p}
            zoom={view.zoom}
            paused={size.width > 0 && !inView(p, view, size.width, size.height)}
            onRemove={list.frames.length > 1 ? () => setList(removeFrame(list, p.id)) : undefined}
          >
            <iframe title={p.size} srcDoc={SIZES_STORY_PAGE} />
          </SizeFrame>
        ))}
      </SizesCanvas>
    </div>
  );
}

const listOf = (sizes: string[]): FrameList => {
  const parsed = parseSizes(sizes);
  return "list" in parsed ? parsed.list : defaultFrames();
};

const meta = {
  title: "Browser/SizesCanvas",
  component: Explorer,
  // The canvas fills the story edge to edge, as it fills the Browser, with none of Storybook's padding round it.
  parameters: { layout: "fullscreen" },
  args: { start: defaultFrames() },
} satisfies Meta<typeof Explorer>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The four default sizes, fitted: phone, tablet, laptop and desktop, each page laid out at its true width. Drag the background, hold space, or ctrl-scroll. */
export const Default: Story = {};

/** One frame: it cannot be removed, so the canvas is never empty. */
export const OneFrame: Story = { args: { start: listOf(["phone"]) } };

/** Six frames, the most the canvas holds: adding is off, and the count says so. */
export const Full: Story = { args: { start: listOf(["phone_small", "phone", "tablet", "laptop", "desktop", "1920x1080"]) } };
