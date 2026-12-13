See the active tab of this thread's browser panel, on the operator's screen (they watch, and can press Stop), without changing it. Workflow: snapshot, act with browser_act by ref, then snapshot again only to check what changed. Take a screenshot only for how the page looks or to target what a snapshot does not list.
- "snapshot": the page in reading order, one line per element: [ref] role "name" state. Cheaper and more exact than a screenshot. Refs go stale when the page changes; "(offscreen)" elements scroll in when acted on. query, interactive_only and viewport_only shorten it.
- "screenshot": the visible page as an image, for layout and visual bugs, or x/y targets a snapshot lacks (canvas, map). region zooms in.
- "tabs": the browser's one tab (every action works on it); new_tab_url opens a page in its place, close empties it.
- "console": console output since the page loaded.
- "network": requests since the page loaded: status, type, time, size (no bodies or headers).
- "wait": until text or a CSS selector appears (or, with gone, disappears), or for seconds.
