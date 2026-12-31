// Every `--cs-*` token the desktop sets, by name and without the prefix: the
// one list the theme table (themes.ts), the tokens.css it is written into
// (render.ts) and the decks drawn at run time (lib/deck.ts) all read. A name
// added here must be given a value by every theme, or `npm run check` fails.

/**
 * The stacking layers a fixed or floating part sits on, lowest first: a
 * module sets `z-index: var(--cs-layer-*)`, never a bare number of 20 or
 * more (small local values, -1 to 3, inside one component are fine).
 */
export const LAYER_TOKENS = [
  // A list dropped from a field inside its panel: the composer's slash and @-mention lists.
  "layer-dropdown",
  // A side panel over the panels and the bottom bar (ui/Flyover).
  "layer-flyover",
  // An agent's notice at the bottom right.
  "layer-toast",
  // A dialog's scrim and whatever fills the window like one: Dialog, Palette, Search, Settings.
  "layer-dialog",
  // A picture opened full-window, over a dialog it was opened from.
  "layer-lightbox",
  // A hover card, placed against the window.
  "layer-hover-card",
  // A menu, over everything a menu can be opened from.
  "layer-menu",
  // A tooltip (ui/Tooltip), over whatever it names, menus included.
  "layer-tooltip",
  // macOS's traffic lights where the page draws them (shell/TrafficLights), over all of it and level with index.html's splash.
  "layer-window-buttons",
] as const;
export type LayerToken = (typeof LAYER_TOKENS)[number];

/** The tokens every page has whatever the theme: spacing, corners, type, sizes, motion, elevation, stacking and the chart colours. */
export const ROOT_TOKENS = [
  "space-xs",
  "space-sm",
  "space-md",
  "space-lg",
  "space-xl",
  "space-xxl",
  "radius-xs",
  "radius-sm",
  "radius-md",
  "radius-lg",
  "radius-xl",
  "radius-xxl",
  "radius-pill",
  "text-micro",
  "text-tiny",
  "text-small",
  "text-base",
  "text-large",
  "text-reading",
  "text-lead",
  "text-subhead",
  "text-headline",
  "text-display",
  "text-stamped",
  "button-height",
  "button-pad-h",
  "button-pad-v",
  "button-label",
  "button-large-height",
  "icon-sm",
  "min-target",
  "motion-fast",
  "motion-normal",
  "motion-slow",
  "shadow-sm",
  "shadow-md",
  "shadow-lg",
  ...LAYER_TOKENS,
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "chart-6",
  "chart-7",
  "chart-8",
  "chart-ramp-low",
  "chart-ramp-high",
] as const;
export type RootToken = (typeof ROOT_TOKENS)[number];

/** The status tokens a colour vision re-cuts, the terminal's red and green, and the frame drawn from them. */
export const VISION_TOKENS = [
  "state-working",
  "state-waiting",
  "state-done",
  "state-error",
  "success-fill",
  "success-text",
  "success-on-fill",
  "success-subtle",
  "warning-fill",
  "warning-text",
  "warning-on-fill",
  "warning-subtle",
  "danger-fill",
  "danger-text",
  "danger-on-fill",
  "danger-subtle",
  "info-fill",
  "info-text",
  "info-on-fill",
  "info-subtle",
  "term-ansi-1",
  "term-ansi-2",
  "term-ansi-9",
  "term-ansi-10",
  "frame",
] as const;
export type VisionToken = (typeof VISION_TOKENS)[number];

/** The deck's colours: what every theme sets, in the order tokens.css writes them. */
export const COLOUR_TOKENS = [
  "bg",
  "bg-deep",
  "bg-alt",
  "surface",
  "surface-raised",
  "surface-overlay",
  "input-bg",
  "border",
  "border-strong",
  "text-primary",
  "text-secondary",
  "text-tertiary",
  "text-disabled",
  "accent",
  "accent-text",
  "accent-solid",
  "on-accent",
  "accent-subtle",
  "focus-ring",
  "hover",
  "hover-strong",
  "hover-wash",
  "selected-bg",
  "on-selected",
  "on-selected-muted",
  "text-selection",
  "pressed",
  "disabled-bg",
  "scrim",
  "scrollbar-thumb",
  "scrollbar-thumb-hover",
  "state-working",
  "state-waiting",
  "state-done",
  "state-error",
  "state-idle",
  "success-fill",
  "success-text",
  "success-on-fill",
  "success-subtle",
  "warning-fill",
  "warning-text",
  "warning-on-fill",
  "warning-subtle",
  "danger-fill",
  "danger-text",
  "danger-on-fill",
  "danger-subtle",
  "info-fill",
  "info-text",
  "info-on-fill",
  "info-subtle",
  "panel-list",
  "panel-chat",
  "key-fill",
] as const;
export type ColourToken = (typeof COLOUR_TOKENS)[number];

/** The terminal's palette. */
export const TERMINAL_TOKENS = [
  "term-bg",
  "term-fg",
  "term-cursor",
  "term-selection",
  "term-ansi-0",
  "term-ansi-1",
  "term-ansi-2",
  "term-ansi-3",
  "term-ansi-4",
  "term-ansi-5",
  "term-ansi-6",
  "term-ansi-7",
  "term-ansi-8",
  "term-ansi-9",
  "term-ansi-10",
  "term-ansi-11",
  "term-ansi-12",
  "term-ansi-13",
  "term-ansi-14",
  "term-ansi-15",
] as const;
export type TerminalToken = (typeof TERMINAL_TOKENS)[number];

/** Every token a theme sets, in order: its colours, its terminal, then its window frame. */
export const DECK_TOKENS = [...COLOUR_TOKENS, ...TERMINAL_TOKENS, "frame"] as const;
export type DeckToken = (typeof DECK_TOKENS)[number];

/** The colour visions a theme may re-cut its status tokens for. */
export const VISION_KEYS = ["deuteranomaly", "protanomaly", "deuteranopia", "protanopia"] as const;
export type VisionKey = (typeof VISION_KEYS)[number];

/** A built-in theme: what its picker and comment call it, its colour scheme, every deck token, and what each colour vision changes. */
export type ThemeSpec = {
  readonly label: string;
  readonly scheme: "light" | "dark";
  readonly tokens: Readonly<Record<DeckToken, string>>;
  readonly visions?: Readonly<Partial<Record<VisionKey, Readonly<Partial<Record<VisionToken, string>>>>>>;
};
