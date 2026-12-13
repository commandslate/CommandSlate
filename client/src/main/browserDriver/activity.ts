// What the operator sees of an agent driving a window's Browser, and the Stop
// that window's operator pressed. One per window: its Browser page may be
// remade when its tab hides, and Stop must outlast that.
import { IDLE_ACTIVITY, type BrowserActivity } from "../../shared/browserControl.ts";

/** How long the glow stays after the last action. */
const LINGER_MS = 8_000;

/** How long the cursor takes to glide to a new point; the driver waits it out. */
export const GLIDE_MS = 320;

export class AgentActivity {
  private state: BrowserActivity = { ...IDLE_ACTIVITY };
  private idle: ReturnType<typeof setTimeout> | null = null;
  private stopListeners = new Set<() => void>();

  constructor(private readonly publish: (activity: BrowserActivity) => void) {}

  get stopped(): boolean {
    return this.state.stopped;
  }

  get cursor(): { x: number; y: number } | null {
    return this.state.cursor;
  }

  get viewportWidth(): number {
    return this.state.viewportWidth;
  }

  private set(patch: Partial<BrowserActivity>): void {
    this.state = { ...this.state, ...patch };
    this.publish(this.state);
  }

  touch(label: string): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.set({ driving: false, focus: null }), LINGER_MS);
    this.set({ driving: true, label });
  }

  moveTo(x: number, y: number, viewportWidth: number, drag = false): void {
    this.set({ cursor: { x, y, drag }, ...(viewportWidth > 0 && { viewportWidth }) });
  }

  click(count = 1): void {
    this.set({ clicks: this.state.clicks + 1, clickCount: count });
  }

  focusOn(rect: [number, number, number, number] | null, viewportWidth: number): void {
    this.set({ focus: rect, ...(viewportWidth > 0 && { viewportWidth }) });
  }

  clearFocus(): void {
    if (this.state.focus) this.set({ focus: null });
  }

  setViewport(viewport: string | null, scale = 1): void {
    this.set({ viewport, viewportScale: viewport ? scale : 1 });
  }

  /** The operator's Stop: refuses what comes next and cuts short what is running. */
  stop(): void {
    if (this.idle) clearTimeout(this.idle);
    this.set({ stopped: true, driving: false, focus: null });
    for (const listener of this.stopListeners) listener();
  }

  resume(): void {
    this.set({ stopped: false });
  }

  /** Calls [listener] when Stop is pressed; the returned function forgets it. */
  onStop(listener: () => void): () => void {
    this.stopListeners.add(listener);
    return () => this.stopListeners.delete(listener);
  }

  snapshot(): BrowserActivity {
    return this.state;
  }
}
