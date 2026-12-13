// What the tool-result cards ask of the engine: a setup card's "Install
// packages", and opening what a card links to. The cards' contents are worked
// out in the engine (`rust/engine/src/chat_cards`); this only fetches and
// opens.
import { ask, openInBrowser } from "../../store.ts";

/** A link a card carries (a ticket), in the browser. */
export const openCardLink = (url: string) => openInBrowser(url);

/** What an "Install packages" came to: done, or why it did not finish. */
export type InstallOutcome = { ok: true } | { ok: false; note: string };

/** One install per checkout, so a second click (or a second card) follows the running one. */
const installs = new Map<string, Promise<InstallOutcome>>();

/** The install running or last run in [directory], if any. */
export const installOf = (directory: string) => installs.get(directory);

/** Fetches [directory]'s packages, as the setup card's "Install packages" (installSetupPackages). */
export function installPackages(workspaceDir: string, threadId: string, directory: string): Promise<InstallOutcome> {
  const running = installs.get(directory);
  if (running) return running;
  const run = ask({ type: "installSetupPackages", workspaceDir, threadId, directory }, "setupInstalled").then(
    (reply): InstallOutcome => (reply.note ? { ok: false, note: reply.note } : { ok: true }),
    (e: unknown): InstallOutcome => ({ ok: false, note: e instanceof Error ? e.message : String(e) }),
  );
  installs.set(directory, run);
  // A failed one may be tried again.
  void run.then((outcome) => {
    if (!outcome.ok && installs.get(directory) === run) installs.delete(directory);
  });
  return run;
}
