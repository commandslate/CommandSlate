// A thread's Snooze and Tidy away, in its right-click menu (shelf1). Both act
// on the group's top thread: a sub-thread never leaves the list alone.
import { AlarmClock, AlarmClockOff, BrushCleaning, ListRestart } from "lucide-react";

import type { ThreadRecord } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { snoozePresets, wakeTime } from "../../lib/snoozeTimes.ts";
import { askSnooze, canShelve, snoozeThread, tidyThread, useStore } from "../../store.ts";
import { MenuItem, MenuSub } from "../../ui/Menu.tsx";
import { shelfOf, topThreadOf } from "../shelves.ts";

const ICON = 14;

export function ShelfItems(props: { thread: ThreadRecord; workspaceDir?: string }) {
  const { thread, workspaceDir } = props;
  const can = useStore((s) => canShelve(s, thread.id));
  const siblings = useStore((s) => (workspaceDir === undefined || workspaceDir === s.workspaceDir ? s.threads : (s.spaceThreads[workspaceDir] ?? [])));
  if (!can || thread.archivedAt) return null;
  const top = topThreadOf(thread, siblings);
  const shelf = shelfOf(top);
  const hint = top.id === thread.id ? undefined : l10n.shelf.withGroup(top.title || l10n.untitled);
  return (
    <>
      {shelf === "snoozed" ? (
        <MenuItem icon={<AlarmClockOff size={ICON} />} data-action="unsnooze" shortcut="z" hint={l10n.shelf.until(wakeTime(top.snoozed!.until))} onClick={() => void snoozeThread(top.id, null, workspaceDir)}>
          {l10n.shelf.unsnooze}
        </MenuItem>
      ) : (
        <MenuSub icon={<AlarmClock size={ICON} />} label={l10n.shelf.snooze} data-action="snooze" shortcut="z">
          {snoozePresets().map((p, i) => (
            <MenuItem key={p.id} data-action={`snooze-${p.id}`} shortcut={String(i + 1)} hint={p.when} onClick={() => void snoozeThread(top.id, p.until, workspaceDir)}>
              {p.label}
            </MenuItem>
          ))}
          <MenuItem data-action="snooze-pick" shortcut="0" onClick={() => askSnooze(top.id, workspaceDir)}>
            {l10n.shelf.pickTime}
          </MenuItem>
        </MenuSub>
      )}
      {shelf === "tidied" ? (
        <MenuItem icon={<ListRestart size={ICON} />} data-action="untidy" shortcut="t" onClick={() => void tidyThread(top.id, false, workspaceDir)}>
          {l10n.shelf.bringBack}
        </MenuItem>
      ) : (
        // A pinned or snoozed one is never tidied, so it is not offered there.
        shelf === undefined &&
        !top.pinned && (
          <MenuItem icon={<BrushCleaning size={ICON} />} data-action="tidy" shortcut="t" hint={hint} onClick={() => void tidyThread(top.id, true, workspaceDir)}>
            {l10n.shelf.tidy}
          </MenuItem>
        )
      )}
    </>
  );
}
