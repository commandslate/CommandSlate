// A looping CSS animation (a spinner, a pulse, the working spheres) runs on
// the compositor and asks nothing of the main thread, until something in the
// document listens for `animationiteration`. From then on Chromium wakes the
// main thread at the end of every loop of every animation to send the event,
// and each wake restyles whatever is animating for a few frames. React
// listens for every event it knows on each root and portal, this one too,
// though nothing in the app takes it. So the listener is never added.

const LOOPED = new Set(["animationiteration", "webkitAnimationIteration"]);

/** Call before the first React root: no listener for a CSS animation's loops is added from here on. */
export function ignoreAnimationLoops(): void {
  const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (this: EventTarget, type: string, ...rest: [EventListenerOrEventListenerObject | null, (boolean | AddEventListenerOptions)?]) {
    if (LOOPED.has(type)) return;
    add.call(this, type, ...rest);
  };
}
