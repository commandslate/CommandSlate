import { Star, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { l10n } from "../../l10n.ts";
import { noteStarAsked, getState, notify, starAskedThisRun, starNow, stopStarAsking, useStore } from "../../store.ts";
import { starDue, starPromptOf } from "../../starPrompt.ts";
import { Button } from "../../ui/Button.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import styles from "./StarPrompt.module.scss";

/** A beat after the last thread settles, so the card never lands on the reply's last line. */
const QUIET_MS = 4000;

/** Whether a dialog or the palette is over the window. */
const covered = (s: { asking: unknown; settingsOpen: boolean }) => s.asking !== null || s.settingsOpen || document.querySelector('[role="dialog"]') !== null;

/**
 * A once-in-a-while ask for a GitHub star, at the window's foot, after real
 * use and when a thread has just finished. Starring happens only on its
 * button; closing it any other way is "Maybe later".
 */
export function StarPrompt() {
  const stored = useStore((s) => s.settings.starPrompt);
  const loaded = useStore((s) => s.settingsLoaded);
  const working = useStore((s) => s.workingWorkspaces.length > 0);
  const [open, setOpen] = useState(false);
  const wasWorking = useRef(false);
  const [settled, setSettled] = useState(0);
  // A thread finishing is the quiet moment: the count of those rises each time work stops.
  useEffect(() => {
    if (wasWorking.current && !working) setSettled((n) => n + 1);
    wasWorking.current = working;
  }, [working]);
  useEffect(() => {
    if (!loaded || settled === 0 || open || starAskedThisRun()) return;
    const timer = window.setTimeout(() => {
      const s = getState();
      if (starAskedThisRun() || s.workingWorkspaces.length > 0 || covered(s) || !starDue(starPromptOf(s.settings.starPrompt), Date.now())) return;
      noteStarAsked();
      setOpen(true);
    }, QUIET_MS);
    return () => window.clearTimeout(timer);
  }, [loaded, settled, open, stored]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  if (!open) return null;
  return (
    <section className={styles.card} role="region" aria-labelledby="star-prompt-title" data-star-prompt>
      <Star size={16} className={styles.icon} />
      <div className={styles.lines}>
        <h2 id="star-prompt-title">{l10n.starPrompt.title}</h2>
        <p>{l10n.starPrompt.body}</p>
        <div className={styles.actions}>
          <Button
            autoFocus
            variant="primary"
            data-action="star-on-github"
            onClick={() => {
              setOpen(false);
              void starNow().then((starred) => notify("success", [starred ? l10n.starPrompt.thanks : l10n.starPrompt.opened]));
            }}
          >
            {l10n.starPrompt.star}
          </Button>
          <Button data-action="star-later" onClick={() => setOpen(false)}>
            {l10n.starPrompt.later}
          </Button>
          <Button
            variant="quiet"
            data-action="star-never"
            onClick={() => {
              setOpen(false);
              stopStarAsking();
            }}
          >
            {l10n.starPrompt.never}
          </Button>
        </div>
      </div>
      <IconButton title={l10n.starPrompt.later} data-action="star-dismiss" onClick={() => setOpen(false)}>
        <X size={14} />
      </IconButton>
    </section>
  );
}
