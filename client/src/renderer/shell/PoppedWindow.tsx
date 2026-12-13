// A popped window: a thread and its deck, or a teammate and its deck, nothing
// else. It runs on the same engine as the workspace window, so the chat is
// the same chat.
import { useEffect } from "react";

import { Palette } from "../palette/Palette.tsx";
import { SearchModal } from "../search/SearchModal.tsx";
import { TeamPanel } from "../team/TeamPanel.tsx";
import { closeAsking, POPPED_TEAMMATE, useStore } from "../store.ts";
import styles from "./PoppedWindow.module.scss";
import { ThreadPanel } from "./ThreadPanel.tsx";

export function PoppedWindow() {
  const title = useStore((s) => (POPPED_TEAMMATE ? s.team.find((t) => t.id === POPPED_TEAMMATE)?.name : s.threads.find((t) => t.id === s.threadId)?.title));
  const loaded = useStore((s) => (POPPED_TEAMMATE ? s.team.length > 0 : s.threads.length > 0));
  const gone = useStore((s) => (POPPED_TEAMMATE ? !s.team.some((t) => t.id === POPPED_TEAMMATE) : s.threadId === null));
  // Quick search and the palette are the menu items the main process sends
  // here, scoped to this window's thread.
  const asking = useStore((s) => s.asking);

  // Named for the window list and the Dock's menu.
  useEffect(() => {
    if (title) document.title = title;
  }, [title]);
  // A thread deleted or a teammate removed elsewhere takes its window with it.
  useEffect(() => {
    if (loaded && gone) window.close();
  }, [loaded, gone]);

  return (
    <div className={styles.window}>
      {POPPED_TEAMMATE ? <TeamPanel /> : <ThreadPanel />}
      {asking === "search" && <SearchModal onClose={closeAsking} />}
      {asking === "palette" && <Palette onClose={closeAsking} />}
    </div>
  );
}
