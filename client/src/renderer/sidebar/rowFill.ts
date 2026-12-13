// Whether a thread row stands on a fill of its own, and which. Stored as the
// `threadRowFill` setting, picked in Settings > Appearance > Thread rows.
import { useStore } from "../store.ts";

/**
 * - none: the bare panel, as rows were (hover and the open thread still fill).
 * - soft: a faint wash of the text colour, so each row reads as a block.
 * - card: the theme's raised surface with a hairline, a card per row.
 * - tone: soft, tinted with the row's edge colour (needs you, ready, merged).
 */
export const ROW_FILLS = ["none", "soft", "card", "tone"] as const;
export type RowFill = (typeof ROW_FILLS)[number];

export const DEFAULT_ROW_FILL: RowFill = "none";

/** A stored `threadRowFill` as a fill a row can wear; anything else is the default. */
export const rowFillOf = (stored: unknown): RowFill => ROW_FILLS.find((f) => f === stored) ?? DEFAULT_ROW_FILL;

/** The fill every thread and sub-thread row wears. */
export const useRowFill = (): RowFill => useStore((s) => rowFillOf(s.settings.threadRowFill));
