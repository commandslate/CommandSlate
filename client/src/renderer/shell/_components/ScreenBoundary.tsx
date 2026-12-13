// What keeps the window drawn when a component fails. Without a boundary
// React takes the whole tree off the page for one throw in a render or an
// effect's cleanup, and the window is left showing only its ground until it
// is closed. This one records the failure with the component it came from,
// draws the screen again at once, and only when that keeps failing shows a
// way out (try again, or reload the window). Agents run in the engine, so
// none of this touches them.
import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";

import { diagnostics } from "../../diagnostics/diagnostics.ts";
import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { EmptyState } from "../../ui/EmptyState.tsx";

/** Redraws allowed within [WINDOW_MS] before the screen gives up and asks. */
const RETRIES = 3;
const WINDOW_MS = 30_000;

/** `failed` holds the screen empty between the throw and its redraw. */
type State = { attempt: number; failures: number[]; stuck: boolean; failed: boolean };

/** Whether a failure now, after [failures] (their times), leaves the screen stuck. */
export function stuckAfter(failures: readonly number[], now: number): { failures: number[]; stuck: boolean } {
  const recent = [...failures.filter((t) => now - t < WINDOW_MS), now];
  return { failures: recent, stuck: recent.length > RETRIES };
}

export class ScreenBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { attempt: 0, failures: [], stuck: false, failed: false };

  static getDerivedStateFromError(): Partial<State> {
    // The count and the redraw are settled in componentDidCatch.
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    diagnostics.record("app", "The window failed to draw", { error, context: { component: info.componentStack?.trim().split("\n").slice(0, 8).join(" ") } });
    this.setState((was) => {
      const next = stuckAfter(was.failures, Date.now());
      // A new key draws the screen afresh; the store still holds everything it showed.
      return { ...next, failed: false, attempt: next.stuck ? was.attempt : was.attempt + 1 };
    });
  }

  private retry = () => this.setState((was) => ({ attempt: was.attempt + 1, failures: [], stuck: false }));

  render() {
    if (this.state.failed) return null;
    if (this.state.stuck) {
      return (
        <EmptyState
          headline={l10n.screenBrokenHeadline}
          data-empty="screen-broken"
          action={
            <>
              <Button variant="primary" onClick={this.retry}>
                {l10n.screenBrokenRetry}
              </Button>{" "}
              <Button onClick={() => window.location.reload()}>{l10n.screenBrokenReload}</Button>
            </>
          }
        >
          {l10n.screenBrokenBody}
        </EmptyState>
      );
    }
    return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
  }
}
