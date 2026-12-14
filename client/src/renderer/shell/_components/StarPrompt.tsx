import { Star, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { l10n } from "../../l10n.ts";
import { getState, ghStarStatus, noteAlreadyStarred, noteStarAsked, notify, starAskedThisRun, starNow, stopStarAsking, useStore } from "../../store.ts";
import { starDue, starPromptOf } from "../../starPrompt.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import styles from "./StarPrompt.module.scss";

/** A beat after the last thread settles, so the ask never lands on the reply's last line. */
const QUIET_MS = 4000;

/** Whether a dialog or the palette is over the window. */
const covered = (s: { asking: unknown; settingsOpen: boolean }) => s.asking !== null || s.settingsOpen || document.querySelector('[role="dialog"]') !== null;

/** What the ask's buttons do; closing it any other way is "Maybe later". */
type StarActions = { onStar: () => void; onLater: () => void; onNever: () => void };

/**
 * A once-in-a-while ask for a GitHub star, when a thread has just finished.
 * With `gh` signed in a star is one click, so it is a centred popup after the
 * first thread; without, a card at the window's foot after real use. Never
 * shown once starred, here, in Settings or (as `gh` tells) on GitHub.
 */
export function StarPrompt() {
  const stored = useStore((s) => s.settings.starPrompt);
  const loaded = useStore((s) => s.settingsLoaded);
  const working = useStore((s) => s.workingWorkspaces.length > 0);
  const [open, setOpen] = useState<"card" | "popup" | null>(null);
  const wasWorking = useRef(false);
  const [settled, setSettled] = useState(0);
  // A thread finishing is the quiet moment: the count of those rises each time work stops.
  useEffect(() => {
    if (wasWorking.current && !working) setSettled((n) => n + 1);
    wasWorking.current = working;
  }, [working]);
  useEffect(() => {
    if (!loaded || settled === 0 || open || starAskedThisRun()) return;
    // Asked now, not at startup, so it is answered by the time the beat is over.
    const gh = ghStarStatus();
    let gone = false;
    const timer = window.setTimeout(async () => {
      const status = await gh;
      const s = getState();
      if (gone || starAskedThisRun() || s.starredThisRun) return;
      if (status === "starred") return noteAlreadyStarred();
      if (s.workingWorkspaces.length > 0 || covered(s) || !starDue(starPromptOf(s.settings.starPrompt), Date.now(), status === "unstarred")) return;
      noteStarAsked();
      setOpen(status === "unstarred" ? "popup" : "card");
    }, QUIET_MS);
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [loaded, settled, open, stored]);
  if (!open) return null;
  const actions: StarActions = {
    onStar: () => {
      setOpen(null);
      void starNow().then((starred) => notify("success", [starred ? l10n.starPrompt.thanks : l10n.starPrompt.opened]));
    },
    onLater: () => setOpen(null),
    onNever: () => {
      setOpen(null);
      stopStarAsking();
    },
  };
  return open === "popup" ? <StarPopup {...actions} /> : <StarCard {...actions} />;
}

/** The ask with `gh` signed in: a centred dialog whose primary button stars through it. */
export function StarPopup(props: StarActions) {
  return (
    <Dialog title={l10n.starPrompt.title} onClose={props.onLater}>
      <div className={styles.popupBody} data-star-prompt="popup">
        <Star size={20} className={styles.icon} />
        <DialogBody>{l10n.starPrompt.popupBody}</DialogBody>
      </div>
      <DialogActions>
        <Button variant="quiet" data-action="star-never" onClick={props.onNever}>
          {l10n.starPrompt.never}
        </Button>
        <Button data-action="star-later" onClick={props.onLater}>
          {l10n.starPrompt.later}
        </Button>
        <Button autoFocus variant="primary" data-action="star-on-github" onClick={props.onStar}>
          <Star size={15} />
          {l10n.starPrompt.star}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** The ask without `gh`: a card at the window's foot; its star opens the repo in the browser. */
export function StarCard(props: StarActions) {
  const { onLater } = props;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onLater();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onLater]);
  return (
    <section className={styles.card} role="region" aria-labelledby="star-prompt-title" data-star-prompt>
      <Star size={16} className={styles.icon} />
      <div className={styles.lines}>
        <h2 id="star-prompt-title">{l10n.starPrompt.title}</h2>
        <p>{l10n.starPrompt.body}</p>
        <div className={styles.actions}>
          <Button autoFocus variant="primary" data-action="star-on-github" onClick={props.onStar}>
            {l10n.starPrompt.star}
          </Button>
          <Button data-action="star-later" onClick={onLater}>
            {l10n.starPrompt.later}
          </Button>
          <Button variant="quiet" data-action="star-never" onClick={props.onNever}>
            {l10n.starPrompt.never}
          </Button>
        </div>
      </div>
      <IconButton title={l10n.starPrompt.later} data-action="star-dismiss" onClick={onLater}>
        <X size={14} />
      </IconButton>
    </section>
  );
}
