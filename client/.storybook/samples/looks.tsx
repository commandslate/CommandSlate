// Themes an agent saved (<data root>/themes, read through the engine's
// `looks`), and a decorator that reads them and wears the store's theme as
// App does, so a story can show the saved tiles and a saved theme worn.
import type { Decorator } from "@storybook/react-vite";
import { useEffect, type ReactNode } from "react";

import type { LooksReply } from "../../src/engine/wire.ts";
import { useLooksSync } from "../../src/renderer/lib/looks.ts";
import { useDeck } from "../../src/renderer/lib/theme.ts";
import type { BridgeMock } from "../mocks/index.ts";

/** Two saved themes as their files hold them: one dark on Carbon, one light on Light. */
const SAVED_THEMES: Record<string, unknown>[] = [
  {
    id: "harbour",
    name: "Harbour",
    dark: true,
    basedOn: "carbon",
    description: "Deep blue-green with a brass accent.",
    tokens: { background: "#0e1a22", surface: "#14242e", surfaceVariant: "#1b2f3a", primary: "#3ba7a0", accent: "#c9a14a", textPrimary: "#e6eef0", border: "#2a404c" },
  },
  {
    id: "paper",
    name: "Paper",
    dark: false,
    basedOn: "light",
    tokens: { background: "#f7f3ea", surface: "#fffdf7", primary: "#8a5a2b", accent: "#2f6f62", textPrimary: "#2a2520" },
  },
];

/** Two saved backdrops as their files hold them: a gradient, and a page (not run in a tile). */
export const SAVED_BACKDROPS: Record<string, unknown>[] = [
  { id: "dusk", name: "Dusk", css: "radial-gradient(circle at 80% 10%, #ffcf6b55, transparent 40%), linear-gradient(180deg, #0b1020, #241a3a)", dark: true },
  { id: "rain", name: "ASCII rain", html: { file: "rain.html" }, color: "#05070d", dark: true },
];

/** The engine's `looks`: the saved themes and backdrops, with [backdrop] the one chosen. */
export function looksAsks(themes: Record<string, unknown>[] = SAVED_THEMES, backdrops: Record<string, unknown>[] = [], backdrop: string | null = null): NonNullable<BridgeMock["ask"]> {
  const reply = (): LooksReply => ({ type: "looks", themes, backdrop, backdrops });
  return { looks: () => reply() };
}

/** Reads the saved themes as the main window does, and puts the store's theme on <html> as App does. */
function Looks(props: { children: ReactNode }) {
  useLooksSync();
  const { theme, vision } = useDeck();
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.vision = vision;
  }, [theme, vision]);
  return <>{props.children}</>;
}

/**
 * [Looks] as a decorator. It needs an engine with `look1` in the store's
 * status. The saved themes stay on the page once read: the looks module
 * keeps them beside the store.
 */
export const withLooks: Decorator = (Story) => (
  <Looks>
    <Story />
  </Looks>
);
