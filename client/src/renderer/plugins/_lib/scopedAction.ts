// An action a data component sends for one of its rows, nodes, cards or
// events. Its bindings read in that item's place, as a List template's do
// ({"@path": "title"} is the row's title), when the items are bound; the
// component's own facts about it (its key, where a card went) are added to an
// event's context. A function call (openUrl, copyText) runs as a Button's.
import type { ComponentContext } from "@a2ui/web_core/v1_0";

type Fact = string | number | boolean;

/** The path a property is bound to, or null for a literal. */
export function boundPath(value: unknown): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const path = (value as { "@path"?: unknown })["@path"];
  return typeof path === "string" ? path : null;
}

const isThenable = (v: unknown): v is PromiseLike<unknown> => v !== null && typeof v === "object" && typeof (v as { then?: unknown }).then === "function";

/**
 * Sends [raw] (the action as the plugin wrote it) from [context]'s component.
 * With [items] bound, its bindings read under [place], the item's path below
 * the bound list (`[3]` for a row, `[0, "children", 2]` for a node). [facts]
 * join an event's context and win over the plugin's own entries of the same name.
 */
export async function sendScoped(context: ComponentContext, raw: unknown, items: unknown, place: readonly (string | number)[] | null, facts: Record<string, Fact> = {}) {
  if (raw === null || typeof raw !== "object") return;
  const action = raw as Record<string, unknown>;
  const base = boundPath(items);
  const data = base !== null && place !== null ? place.reduce((at, segment) => at.nested(String(segment)), context.dataContext.nested(base)) : context.dataContext;
  const event = action.event;
  if (event !== null && typeof event === "object" && !Array.isArray(event)) {
    const ev = event as { context?: Record<string, unknown> };
    let resolved = data.resolveAction({ event: { ...ev, context: { ...ev.context, ...facts } } }, { userActivation: true });
    if (isThenable(resolved)) resolved = await resolved;
    if (resolved === undefined) return;
    await context.dispatchAction(resolved as Record<string, unknown>);
    return;
  }
  if (action.functionCall !== undefined) await data.resolveAction(action, { userActivation: true });
}
