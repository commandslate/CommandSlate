import { useContext, useState, type MouseEvent, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { CAPABILITIES } from "../../store.ts";
import { ContextMenu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { readOutReply, stopReadOut, useReadingOut } from "../../voice/tts.ts";
import { ForkContext } from "../_lib/fork.ts";
import { usePluginMenuItems } from "../../plugins/_components/PluginMenuItems.tsx";
import { chatOf, PluginChatTarget } from "../../plugins/_lib/points.ts";

/** What the platform's own menu answers: a field, a link, a picture, a control. */
const LEFT_TO_PLATFORM = "a, img, input, textarea, [contenteditable], button, select";

type Opened = { x: number; y: number; code: string | null; plain: string | null };

/**
 * The right-click menu on a chat message: copy it (the agent's as its text
 * or its markdown), copy the code block clicked in, read it aloud, fork from
 * it. A right click on a selection, a link or a picture is left alone, so
 * the native edit menu offers Copy, Look Up and Copy Link there.
 */
export function useMessageMenu(props: {
  id: string;
  /** The message as sent: markdown for the agent's, the words typed for the operator's. */
  text: string;
  /** The agent's: copied as text or as markdown. */
  markdown?: boolean;
  listen?: boolean;
  /** The operator's message's turn, which a thread's chat can fork from. */
  turnId?: string;
  /** Whose it is, for the plugins' items. */
  role: "user" | "assistant";
}): { onContextMenu: (event: MouseEvent<HTMLElement>) => void; menu: ReactNode } {
  const [opened, setOpened] = useState<Opened | null>(null);
  const speaking = useReadingOut(props.id);
  const forking = useContext(ForkContext);
  const chat = useContext(PluginChatTarget);
  const at = chat && chatOf(chat);
  const pluginItems = usePluginMenuItems(
    "message",
    opened && at ? { kind: "message", ...(at.kind === "thread" ? { threadId: at.id } : { teammateId: at.id }), messageId: props.id, role: props.role, text: props.text } : null,
  );

  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (target.closest(LEFT_TO_PLATFORM)) return;
    if ((window.getSelection()?.toString().trim() ?? "") !== "") return;
    event.preventDefault();
    const code = target.closest("pre")?.textContent ?? null;
    // The words as drawn, without the markdown's marks.
    const plain = props.markdown ? (event.currentTarget.querySelector<HTMLElement>("[data-cite]")?.innerText ?? null) : null;
    setOpened({ x: event.clientX, y: event.clientY, code, plain });
  };

  const copy = (text: string) => void navigator.clipboard.writeText(text);
  const canFork = !!props.turnId && !!forking && forking.runningTurn !== props.turnId;
  const menu = opened && (
    <ContextMenu at={opened} onClose={() => setOpened(null)} data-panel="message-menu">
      {opened.code !== null && (
        <>
          <MenuItem data-action="copy-code" onClick={() => copy(opened.code!)}>
            {l10n.messageMenu.copyCode}
          </MenuItem>
          <MenuSeparator />
        </>
      )}
      {props.markdown ? (
        <>
          <MenuItem data-action="copy-text" onClick={() => copy(opened.plain ?? props.text)}>
            {l10n.messageMenu.copyText}
          </MenuItem>
          <MenuItem data-action="copy-markdown" onClick={() => copy(props.text)}>
            {l10n.messageMenu.copyMarkdown}
          </MenuItem>
        </>
      ) : (
        <MenuItem data-action="copy-message" disabled={!props.text} onClick={() => copy(props.text)}>
          {l10n.messageMenu.copyMessage}
        </MenuItem>
      )}
      {/* Voice runs in the app's main process, so a browser tab has none. */}
      {props.listen && CAPABILITIES.voice && (
        <>
          <MenuSeparator />
          <MenuItem data-action="listen" onClick={() => (speaking ? stopReadOut() : void readOutReply(props.id, props.text))}>
            {speaking ? l10n.messageMenu.stopReading : l10n.messageMenu.readAloud}
          </MenuItem>
        </>
      )}
      {canFork && (
        <>
          <MenuSeparator />
          <MenuItem data-action="fork-from-here" hint={l10n.fork.actionDetail} onClick={() => void forking.fork(props.turnId!)}>
            {l10n.messageMenu.forkFromHere}
          </MenuItem>
        </>
      )}
      {pluginItems}
    </ContextMenu>
  );
  return { onContextMenu, menu };
}
