// Whether the files a piece of markdown names open in the Explorer. Only a
// chat beside a deck turns it on, a thread's or a teammate's, and the files
// shown there: a path in an issue has no checkout to be found in.
import { createContext, useContext, useEffect, useState } from "react";

import { deckCheckouts, explorerKey, locateChatFile, useStore } from "../../store.ts";
import type { FileRef } from "./fileRef.ts";

/** The thread whose checkouts a path is looked up in (`explorerKey`), or null where paths stay plain. */
export const FileLinks = createContext<string | null>(null);

/** What a lookup found: a file, a folder, or nothing there. */
export type Found = "file" | "folder" | null;

/**
 * Each path already asked about, by thread: a transcript names the same file
 * many times. A miss is dropped once answered, so it is asked again.
 */
const located = new Map<string, Promise<Found>>();

/**
 * What `ref` names in the thread's checkouts, so its code span is drawn as a
 * link with the right mark. Null until the engine says so, and wherever
 * links are off.
 */
export function useFileFound(ref: FileRef | null): Found {
  const scope = useContext(FileLinks);
  const threadId = useStore(explorerKey);
  // A repo added to the thread makes more paths findable.
  const checkouts = useStore((s) => deckCheckouts(s).length);
  // An agent often names a file before it writes it ("I'll add `notes.txt`"):
  // a miss is asked again as a turn starts and ends.
  const working = useStore((s) => Boolean(s.chat?.working || s.teammateChat?.working));
  const [found, setFound] = useState<Found>(null);
  const live = ref !== null && scope !== null && scope === threadId;
  const path = ref?.path;
  useEffect(() => {
    if (!live || !path) return setFound(null);
    const key = `${threadId} ${checkouts} ${path}`;
    let asked = located.get(key);
    if (!asked) {
      const ask = locateChatFile(path).then(
        (hit): Found => (hit === null ? null : hit.dir ? "folder" : "file"),
        () => null,
      );
      asked = ask;
      located.set(key, ask);
      void ask.then((hit) => hit === null && located.get(key) === ask && located.delete(key));
    }
    let current = true;
    void asked.then((hit) => current && setFound(hit));
    return () => {
      current = false;
    };
  }, [live, path, threadId, checkouts, working]);
  return live ? found : null;
}
