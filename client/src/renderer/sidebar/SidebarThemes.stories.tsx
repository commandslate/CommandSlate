import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";

import { mocked, updateStore } from "../../../.storybook/mocks/index.ts";
import { listed, SUB_THREADS, sidebarStore, THREAD_COORDINATOR, THREAD_ROWS, THREAD_WORKING, THREADS } from "../../../.storybook/samples/sidebar.tsx";
import { THEME_PAIRS } from "../lib/theme.ts";
import { getState } from "../store.ts";
import { DEFAULT_ROW_LAYOUT, ROW_DENSITIES, type RowDensity } from "./rowLayout.ts";
import { DEFAULT_ROW_FILL, ROW_FILLS, type RowFill } from "./rowFill.ts";
import { Sidebar } from "./Sidebar.tsx";

type Sides = "both" | "dark" | "light";
type Args = { fill: RowFill; density: RowDensity; sides: Sides; height: number };

/** Every story starts with Elsewhere folded, whatever another story kept. */
const elsewhereFolded: Decorator = (Story) => (localStorage.removeItem("cs.elsewhereOpen"), Story());

/**
 * Writes the controls into the store's settings before the columns render,
 * as Settings would have saved them, and tells mounted rows once it has.
 */
function wear(fill: RowFill, density: RowDensity): void {
  const settings = getState().settings;
  const layout = settings.threadRows as { density?: unknown } | undefined;
  if (settings.threadRowFill === fill && layout?.density === density) return;
  getState().settings = { ...settings, threadRowFill: fill, threadRows: { lines: DEFAULT_ROW_LAYOUT.lines, density } };
  queueMicrotask(() => updateStore({}));
}

/** The built-in themes in the picker's order, each pair's dark side then its light one. */
const themesFor = (sides: Sides): string[] =>
  THEME_PAIRS.flatMap((pair) => [...(sides !== "light" ? [pair.dark] : []), ...(sides !== "dark" ? [pair.light] : [])]);

function AllThemes({ fill, density, sides, height }: Args) {
  wear(fill, density);
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 16, padding: 16, background: "#000" }}>
      {themesFor(sides).map((theme) => (
        // cs-sb-half wears the theme's own tokens and frame, as the toolbar's side by side does.
        <section key={theme} className="cs-sb-half" data-theme={theme} style={{ padding: 12, borderRadius: 12 }}>
          <h2 style={{ margin: "0 0 8px", font: "600 12px/1.4 var(--cs-font-sans, system-ui)", color: "var(--cs-text-secondary)" }}>{theme}</h2>
          <div style={{ width: 296, height, display: "flex" }}>
            <Sidebar />
          </div>
        </section>
      ))}
    </div>
  );
}

/**
 * The thread list in every built-in theme at once, for working on the
 * sidebar's look: run Storybook and edit the row styles (the `row-fill`
 * mixin in `styles/_mixins.scss`, `ThreadRow.module.scss`), and every column
 * updates as you save. The controls pick the row fill (`threadRowFill`),
 * the density, which sides to show and how tall each column is. The list
 * holds a coordinator with its sub-threads open, a row that needs you, ready
 * and merged rows, so every edge and fill shows. Scenes are left out: they
 * need their moving backdrop.
 */
const meta = {
  title: "Sidebar/All Themes",
  component: AllThemes,
  decorators: [elsewhereFolded],
  args: { fill: DEFAULT_ROW_FILL, density: DEFAULT_ROW_LAYOUT.density, sides: "both", height: 760 },
  argTypes: {
    fill: { control: "inline-radio", options: ROW_FILLS },
    density: { control: "inline-radio", options: ROW_DENSITIES },
    sides: { control: "inline-radio", options: ["both", "dark", "light"] },
    height: { control: { type: "range", min: 320, max: 1000, step: 20 } },
  },
  parameters: {
    layout: "fullscreen",
    ...mocked({
      store: () =>
        sidebarStore({
          settings: { sidebarRows: ["team"] },
          threads: [THREAD_COORDINATOR, ...SUB_THREADS, ...THREADS],
          threadId: SUB_THREADS[1]!.id,
          view: "thread",
          ...listed([
            ...[THREAD_COORDINATOR, SUB_THREADS[0]!, SUB_THREADS[3]!].map((t) => ({
              id: t.id,
              group: "working" as const,
              working: true,
              waitingOnYou: false,
              questions: 0,
              hasChanges: false,
              merged: false,
              inReview: false,
              status: { kind: "worked" as const, millis: t.workedMs ?? 0, since: Date.now() },
            })),
            ...THREAD_ROWS.map((row) => (row.id === THREAD_WORKING.id ? { ...row, waitingOnYou: true, questions: 2, status: { kind: "questions" as const, count: 2 } } : row)),
          ]),
        }),
      bridge: { ask: { threadTuning: () => ({ type: "tuning", provider: "claude", model: "opus", picked: true }) } },
    }),
  },
} satisfies Meta<typeof AllThemes>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The fill the app wears now. */
export const Default: Story = {};

/** The bare panel, as rows were before fills, to compare against. */
export const NoFill: Story = { args: { fill: "none" } };

/** A card per row: the raised surface and a hairline. */
export const Cards: Story = { args: { fill: "card" } };

/** A faint wash of the text colour on every row, untinted by its edge. */
export const Soft: Story = { args: { fill: "soft" } };
