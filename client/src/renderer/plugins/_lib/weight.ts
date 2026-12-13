import type { CSSProperties } from "react";

/**
 * A component's `weight` in its Row or Column: its share of the room left,
 * as flex-grow. A2UI's hosts lay out as `display: contents`, so the style
 * on a component's own element reaches the Row's or Column's box.
 */
export function weightStyle(weight: unknown): CSSProperties | undefined {
  const w = Number(weight);
  if (!Number.isFinite(w) || w <= 0) return undefined;
  return { flex: `${Math.min(w, 10_000)} 1 0`, minWidth: 0 };
}
