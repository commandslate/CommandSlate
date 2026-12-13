import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { PluginSurface } from "../../../../.storybook/samples/plugins.tsx";

/**
 * The deck catalog's Canvas on a strict deck-catalog surface. Storybook has
 * no main process to serve `cs-file://canvas/`, so each canvas document is
 * staged at a blob address instead: the frame is the same document, held to
 * the same policy by its meta tag and to the same sandbox by its attribute.
 * What the frame writes with `canvas.set` is printed under the surface; its
 * actions are logged as `plugin action`.
 */
const meta = {
  title: "Plugins/Canvas",
  component: PluginSurface,
  parameters: {
    layout: "centered",
    ...mocked({ bridge: { methods: { stageCanvasDocument: async (html: string) => URL.createObjectURL(new Blob([html], { type: "text/html" })) } } }),
  },
  args: { components: [], showData: true, width: 420 },
} satisfies Meta<typeof PluginSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A small board the plugin draws itself: the colours it sends, each a button; picking one writes it and raises `pick`. */
const BOARD = `<style>
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: var(--cs-space-sm); padding: var(--cs-space-xs); }
  button { height: 48px; border: 1px solid var(--cs-border); border-radius: var(--cs-radius-md); cursor: pointer; transition: transform var(--cs-motion-fast) ease; }
  button:hover { transform: scale(1.04); }
  button[aria-pressed="true"] { outline: 2px solid var(--cs-accent); outline-offset: 2px; }
  p { margin: var(--cs-space-sm) var(--cs-space-xs) 0; color: var(--cs-text-secondary); font-size: var(--cs-text-small); }
</style>
<div class="grid" role="group" aria-label="Colours"></div>
<p id="said">Pick a colour.</p>
<script>
  const grid = document.querySelector(".grid");
  let picked = null;
  function draw(colours) {
    grid.replaceChildren(...colours.map((c) => {
      const b = document.createElement("button");
      b.style.background = c;
      b.setAttribute("aria-label", c);
      b.setAttribute("aria-pressed", String(c === picked));
      b.onclick = () => {
        picked = c;
        canvas.set({ picked: c });
        canvas.action("pick", { colour: c });
        document.getElementById("said").textContent = "Picked " + c;
        draw(colours);
      };
      return b;
    }));
  }
  canvas.on("message", (data) => draw((data && data.colours) || []));
  canvas.on("theme", (t) => canvas.set({ picked, themed: t.dark ? "dark" : "light", accent: t.vars["--cs-accent"] }));
</script>`;

export const Board: Story = {
  args: {
    components: [{ id: "root", component: "Canvas", title: "Palette", html: BOARD, height: 160, value: { "@path": "/out" }, send: { "@path": "/palette" }, actions: ["pick"] }],
    dataModel: { palette: { colours: ["#e5484d", "#f5a524", "#30a46c", "#0090ff", "#8e4ec6", "#d6409f", "#12a594", "#6e6e6e"] }, out: {} },
  },
  play: async ({ canvasElement }) => {
    const frame = await waitFor(() => {
      const f = canvasElement.querySelector<HTMLIFrameElement>("iframe[data-canvas]");
      expect(f).not.toBeNull();
      return f!;
    });
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    await expect(frame).toHaveAccessibleName("Palette");
    // The frame got the theme and wrote back through its bound value.
    await waitFor(() => expect(within(canvasElement).getByText(/"themed": "(dark|light)"/)).toBeInTheDocument(), { timeout: 5000 });
    await expect(within(canvasElement).getByText(/"accent": "rgb/)).toBeInTheDocument();
  },
};

/**
 * The frame tries everything it must not do and writes what happened: reach
 * the window that holds it, read cookies or storage, and fetch or load an
 * image from a URL. Every one is blocked, and the policy names each load it
 * refused.
 */
const PROBE = `<script>
  const r = {};
  const attempt = (key, fn) => { try { fn(); r[key] = "open"; } catch (e) { r[key] = "blocked"; } };
  attempt("parentDocument", () => parent.document.body.innerHTML);
  attempt("topLocation", () => String(top.location.href));
  attempt("parentGlobals", () => { if (parent.commandslate === undefined && parent.localStorage === undefined) throw 0; });
  attempt("cookie", () => document.cookie);
  attempt("localStorage", () => localStorage.length);
  attempt("sessionStorage", () => sessionStorage.length);
  attempt("indexedDB", () => indexedDB.open("x"));
  r.origin = String(self.origin);
  const refused = [];
  document.addEventListener("securitypolicyviolation", (e) => refused.push(e.effectiveDirective));
  // The page that holds this frame, which answers any request without a policy in the way.
  const home = location.protocol === "blob:" ? new URL(location.href.slice(5)).origin : "https://commandslate.ai";
  const fetched = fetch(home + "/index.json", { mode: "no-cors" }).then(() => "open", () => "blocked");
  const imaged = new Promise((done) => { const img = new Image(); img.onload = () => done("open"); img.onerror = () => done("blocked"); img.src = home + "/favicon.svg?" + Date.now(); });
  const remote = new Promise((done) => { const img = new Image(); img.onload = () => done("open"); img.onerror = () => done("blocked"); img.src = "https://example.com/x.png"; });
  Promise.all([fetched, imaged, remote]).then(([f, i, x]) => {
    r.fetch = f; r.image = i; r.remoteImage = x;
    setTimeout(() => { r.refused = [...new Set(refused)].sort(); canvas.set({ sandbox: r }); }, 300);
  });
</script>`;

export const Sandbox: Story = {
  args: { components: [{ id: "root", component: "Canvas", title: "Sandbox probe", html: PROBE, height: 80, value: { "@path": "/probe" } }], dataModel: { probe: {} } },
  play: async ({ canvasElement }) => {
    const data = await waitFor(
      () => {
        const pre = canvasElement.querySelector("[data-state=plugin-data]");
        const parsed = JSON.parse(pre?.textContent ?? "{}") as { probe?: { sandbox?: Record<string, unknown> } };
        expect(parsed.probe?.sandbox).toBeDefined();
        return parsed.probe!.sandbox!;
      },
      { timeout: 8000 },
    );
    // No origin and no reach into the app.
    await expect(data.origin).toBe("null");
    for (const key of ["parentDocument", "topLocation", "parentGlobals", "cookie", "localStorage", "sessionStorage", "indexedDB"]) await expect({ [key]: data[key] }).toEqual({ [key]: "blocked" });
    // No network, refused by the policy rather than by luck.
    for (const key of ["fetch", "image", "remoteImage"]) await expect({ [key]: data[key] }).toEqual({ [key]: "blocked" });
    await expect(data.refused).toEqual(expect.arrayContaining(["connect-src", "img-src"]));
  },
};
