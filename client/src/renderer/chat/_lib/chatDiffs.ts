// How the chat draws an edit's diff: the stored `chatDiffs` setting, read
// as a look (ui/diffLook.ts).
import { useStore } from "../../store.ts";
import { DEFAULT_DIFF_LOOK, diffLookOf, type DiffLook } from "../../ui/diffLook.ts";

let last: { stored: unknown; look: DiffLook } = { stored: undefined, look: DEFAULT_DIFF_LOOK };

/** The look every diff in a chat draws. Diffs share one reading of the stored value, so one redraws for it only when it changes. */
export function useChatDiffLook(): DiffLook {
  return useStore((s) => {
    const stored = s.settings.chatDiffs;
    if (last.stored !== stored) last = { stored, look: diffLookOf(stored) };
    return last.look;
  });
}
