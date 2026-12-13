// A popped window's own buttons in its bar: keep it above other apps'
// windows, as a companion beside an editor or browser, and put it back.
import { Pin, PinOff, Undo2 } from "lucide-react";

import { l10n } from "../l10n.ts";
import { pinPoppedWindow, useStore } from "../store.ts";
import { IconButton } from "../ui/IconButton.tsx";

export function PoppedActions(props: { onPutBack: () => void }) {
  const pinned = useStore((s) => s.windowPinned);
  return (
    <>
      <IconButton
        title={pinned ? l10n.windowUnpin : l10n.windowPin}
        aria-pressed={pinned}
        data-action={pinned ? "window-unpin" : "window-pin"}
        onClick={() => void pinPoppedWindow(!pinned)}
      >
        {pinned ? <PinOff size={15} /> : <Pin size={15} />}
      </IconButton>
      <IconButton title={l10n.threadPutBack} data-action="put-back" onClick={props.onPutBack}>
        <Undo2 size={16} />
      </IconButton>
    </>
  );
}
