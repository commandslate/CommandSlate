/**
 * Whether the new-thread box's hint gives way: it stops once the operator
 * focuses the box (a click, Tab, a shortcut) and comes back when the box
 * blurs, but not when the box focuses itself as it opens.
 */
export interface HintFocus {
  /** The next focus is the box's own, not the operator's. */
  auto: boolean;
  /** The operator has the box: the hint stops. */
  engaged: boolean;
}

export type HintFocusEvent =
  /** The box is about to focus itself; [already] when it has focus, so no focus event follows. */
  | { kind: "auto"; already: boolean }
  | { kind: "focus" }
  /** A press in the box, which counts even when it has focus already. */
  | { kind: "pointer" }
  /** [windowLeft] when focus went to another window, not elsewhere in this one. */
  | { kind: "blur"; windowLeft: boolean };

export const HINT_FOCUS_IDLE: HintFocus = { auto: false, engaged: false };

export function hintFocus(state: HintFocus, event: HintFocusEvent): HintFocus {
  switch (event.kind) {
    case "auto":
      return event.already ? state : { auto: true, engaged: false };
    case "focus":
      return { auto: false, engaged: !state.auto };
    case "pointer":
      return { auto: false, engaged: true };
    case "blur":
      // Left for another window while the box held its own focus, the return is the box's own again.
      return { auto: event.windowLeft && !state.engaged, engaged: false };
  }
}
