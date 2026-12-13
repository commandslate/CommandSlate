// The Canvas component's frame policy, one string for both sides: the main
// process serves a staged canvas document under it as a header
// (main/plugins/documents.ts), and the document carries it again as a meta
// tag (renderer/plugins/_lib/canvasFrame.ts), so a frame loaded any other way
// (Storybook's blob address) is held to it too.
//
// Its own inline scripts and styles run; images, fonts and media only from
// data: and blob: (drawn in the frame, never fetched); nothing else loads or
// connects: no fetch, XHR, WebSocket, EventSource, beacon, worker, form post,
// frame or base URL. `sandbox allow-scripts` without `allow-same-origin`
// gives the document an opaque origin: no cookies, no storage, no reach into
// the window that holds it.

export const CANVAS_HOST = "canvas";

/** The directives a meta tag may carry (a meta policy cannot sandbox). */
export const CANVAS_META_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "worker-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

/** The policy the main process serves a canvas document under: the meta tag's, and the sandbox. */
export const CANVAS_POLICY = `${CANVAS_META_POLICY}; sandbox allow-scripts`;
