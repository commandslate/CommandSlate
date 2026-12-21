// How a page an agent showed tells its frame in the chat how tall it is. The
// frame's origin is opaque, so the app cannot measure it: main adds the
// reporter to the page (main/localFiles.ts) and the chat's card hears it
// (renderer/chat/_components/ShownFileCard.tsx). The page is untrusted: all it
// can say is a height, held to bounds.

const TYPE = "cs-shown-height";
const MIN = 80;
const MAX = 20_000;

/** The height in a message from a shown page, held to bounds; null for any other message. */
export function shownPageHeight(data: unknown): number | null {
  if (typeof data !== "object" || data === null) return null;
  const { type, height } = data as { type?: unknown; height?: unknown };
  if (type !== TYPE || typeof height !== "number" || !Number.isFinite(height)) return null;
  return Math.min(MAX, Math.max(MIN, Math.ceil(height)));
}

/**
 * Added at the end of a shown page. A change that follows the frame's own
 * change of height is not reported: a page sized in `vh` would grow for ever.
 */
export const SHOWN_PAGE_REPORTER = `<script>(() => {
  if (parent === window) return;
  const root = document.documentElement;
  let width = innerWidth, resized = false, last = 0;
  const report = () => {
    if (resized) return;
    const box = root.getBoundingClientRect().height;
    const height = Math.ceil(root.scrollHeight > innerHeight ? Math.max(box, root.scrollHeight) : box);
    if (height !== last) parent.postMessage({ type: "${TYPE}", height: (last = height) }, "*");
  };
  addEventListener("resize", () => {
    if (innerWidth !== width) return void (width = innerWidth);
    resized = true;
    // Two frames: the first runs before this resize's own layout is observed.
    requestAnimationFrame(() => requestAnimationFrame(() => (resized = false)));
  });
  const watch = new ResizeObserver(report);
  watch.observe(root);
  if (document.body) watch.observe(document.body);
  addEventListener("load", report);
})()</script>`;
