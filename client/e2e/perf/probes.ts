// What the measurement run puts inside the window. Each is a string because
// it runs in the page, before the app's own code, not in Node.

/**
 * Counts React's commits and which components rendered in each. Installed
 * before the app loads: React reports its commits to whatever sits on
 * `__REACT_DEVTOOLS_GLOBAL_HOOK__`, in its production build too.
 *
 * A component counts as rendered when React did work in it (its
 * PerformedWork flag) or mounted it. A subtree React skipped keeps the same
 * child fiber as last time, so the walk does not go into it.
 */
export const RENDER_PROBE = `(() => {
  if (window.__csPerf) return;
  const perf = (window.__csPerf = { commits: 0, renders: new Map(), why: new Map(), longTasks: [], renderers: 0 });
  const COMPONENTS = new Set([0, 1, 11, 14, 15]);
  const nameOf = (fiber) => {
    const type = fiber.type;
    if (!type || typeof type === "string") return null;
    const inner = type.type ?? type.render ?? type;
    return type.displayName || inner.displayName || inner.name || null;
  };
  // What made it render: the props that are not the ones it last had, else its own state, a store it reads or a context.
  const whyOf = (fiber, was) => {
    if (!was) return "mounted";
    const now = fiber.memoizedProps ?? {};
    const before = was.memoizedProps ?? {};
    const changed = [...new Set([...Object.keys(now), ...Object.keys(before)])].filter((key) => !Object.is(now[key], before[key]));
    return changed.length > 0 ? "props: " + changed.sort().map((key) => key + listChange(before[key], now[key])).join(", ") : "its own state";
  };
  // A list prop that is a new list: how much of it is new, and what differs in the first item that is.
  const listChange = (before, now) => {
    if (!Array.isArray(before) || !Array.isArray(now)) return "";
    if (before.length !== now.length) return " [" + before.length + " to " + now.length + " items]";
    const at = now.findIndex((item, i) => !Object.is(item, before[i]));
    if (at < 0) return " [a new list of the same items]";
    const fresh = now.filter((item, i) => !Object.is(item, before[i])).length;
    const a = before[at], b = now[at];
    const keys = a && b && typeof a === "object" && typeof b === "object" ? [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])) : [];
    const which = b && typeof b === "object" ? ", the first at " + at + (typeof (b.type ?? b.kind) === "string" ? " (" + (b.type ?? b.kind) + ")" : "") : "";
    return " [" + fresh + " of " + now.length + " items new" + which + ", " + (keys.length ? "differing in " + keys.join("/") : "equal in content") + "]";
  };
  const walk = (root) => {
    let fiber = root;
    while (fiber) {
      const was = fiber.alternate;
      const rendered = !was || (fiber.flags & 1) === 1;
      if (rendered && COMPONENTS.has(fiber.tag)) {
        const name = nameOf(fiber);
        if (name) {
          perf.renders.set(name, (perf.renders.get(name) ?? 0) + 1);
          const whys = perf.why.get(name) ?? new Map();
          const why = whyOf(fiber, was);
          whys.set(why, (whys.get(why) ?? 0) + 1);
          perf.why.set(name, whys);
        }
      }
      // The same child as last time: React skipped everything under here.
      const skipped = was && fiber.child === was.child && !rendered;
      if (fiber.child && !skipped) {
        fiber = fiber.child;
        continue;
      }
      while (fiber && fiber !== root && !fiber.sibling) fiber = fiber.return;
      if (!fiber || fiber === root) break;
      fiber = fiber.sibling;
    }
  };
  const hook = (window.__REACT_DEVTOOLS_GLOBAL_HOOK__ ??= {
    supportsFiber: true,
    renderers: new Map(),
    inject(renderer) {
      const id = this.renderers.size + 1;
      this.renderers.set(id, renderer);
      return id;
    },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onScheduleFiberRoot() {},
    checkDCE() {},
    isDisabled: false,
  });
  const inject = hook.inject?.bind(hook);
  hook.inject = (renderer) => {
    perf.renderers += 1;
    return inject ? inject(renderer) : perf.renderers;
  };
  const onCommit = hook.onCommitFiberRoot?.bind(hook);
  hook.onCommitFiberRoot = (id, root, ...rest) => {
    perf.commits += 1;
    try {
      walk(root.current);
    } catch {}
    return onCommit?.(id, root, ...rest);
  };
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) perf.longTasks.push(Math.round(entry.duration));
    }).observe({ type: "longtask", buffered: true });
  } catch {}
  perf.take = () => {
    const out = {
      commits: perf.commits,
      renders: [...perf.renders]
        .sort((a, b) => b[1] - a[1])
        .map(([name, count]) => [name, count, [...perf.why.get(name)].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([why, n]) => why + " (" + n + ")").join("; ")]),
      longTasks: perf.longTasks,
      renderers: perf.renderers,
    };
    perf.commits = 0;
    perf.renders = new Map();
    perf.why = new Map();
    perf.longTasks = [];
    return out;
  };
})();`;

/**
 * What is animating right now, grouped: a running animation makes the window
 * draw a frame on every refresh for as long as it runs, whether or not
 * anything else moves. `compositor` is true when it only moves what the GPU
 * can animate alone (opacity, transform); the rest repaint on the main thread.
 */
export const ANIMATIONS = `(() => {
  const CHEAP = new Set(["opacity", "transform", "translate", "rotate", "scale", "offset", "easing", "composite", "computedOffset"]);
  const groups = new Map();
  for (const animation of document.getAnimations()) {
    if (animation.playState !== "running") continue;
    const effect = animation.effect;
    const target = effect?.target;
    let props = [];
    try {
      props = [...new Set(effect.getKeyframes().flatMap((frame) => Object.keys(frame)))].filter((p) => !["easing", "composite", "computedOffset", "offset"].includes(p));
    } catch {}
    const timing = effect?.getComputedTiming?.() ?? {};
    const name = animation.animationName || animation.transitionProperty || animation.id || "(script)";
    const where = target ? (target.closest?.("[data-part],[data-card],[data-surface],[data-row]")?.getAttributeNames().filter((n) => n.startsWith("data-")).map((n) => n + "=" + target.closest("[data-part],[data-card],[data-surface],[data-row]").getAttribute(n)).slice(0, 2).join(" ") ?? "") : "";
    const tag = target ? target.tagName.toLowerCase() + (typeof target.className === "string" && target.className ? "." + target.className.split(" ")[0] : "") : "?";
    const shown = target ? target.getClientRects().length > 0 && getComputedStyle(target).visibility !== "hidden" : false;
    const key = [name, tag, props.join(","), shown].join("|");
    const held = groups.get(key) ?? { name, target: tag, where, props, count: 0, endless: timing.iterations === Infinity, compositor: props.every((p) => CHEAP.has(p)), shown };
    held.count += 1;
    groups.set(key, held);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count);
})()`;

/** How much the page holds. */
export const CENSUS = `({ nodes: document.getElementsByTagName("*").length, heapMb: Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1048576) })`;

/** Each component that rendered: its name, how often, and what most often made it. */
export type Renders = { commits: number; renders: [string, number, string?][]; longTasks: number[]; renderers: number };
export type Animation = { name: string; target: string; where: string; props: string[]; count: number; endless: boolean; compositor: boolean; shown: boolean };
export type Census = { nodes: number; heapMb: number };
