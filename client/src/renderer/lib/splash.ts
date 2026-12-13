/** How long the splash takes to fade: a little past its transition in index.html. */
const FADE_MS = 300;

/** Fades out the splash index.html draws over the window, then takes it off the page. */
export function dismissSplash(): void {
  const splash = document.getElementById("splash");
  if (!splash) return;
  splash.classList.add("leaving");
  // A timer, not `transitionend`: that never fires where the fade is off or the window is hidden.
  setTimeout(() => splash.remove(), FADE_MS);
}
