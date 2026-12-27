// The Side Chats panel beside a thread: questions asked of the thread's
// conversation that never join it. Each side chat is kept with the thread,
// holds as many exchanges as are asked, and gives its outcome to the
// conversation only when the operator brings it in.
//
// Its box is the thread's composer. On an engine that takes them (side2) a
// question carries files, a `$skill` and a slash command the chat's CLI
// runs; the window's own commands act on the thread and stay in its box.
// With tref2 an `@` refers a question to other threads of the space, as the
// thread's composer does.
import { MessagesSquare } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { Composer, type SendExtras } from "../chat/_components/Composer.tsx";
import { parseTurn } from "../chat/_lib/attachments.ts";
import { useFollowBoxLine } from "../chat/_lib/boxLine.ts";
import type { Recall } from "../chat/_lib/recall.ts";
import { catalog } from "../chat/_lib/slash.ts";
import { l10n } from "../l10n.ts";
import { threadOptions } from "../lib/mention.ts";
import { askSideChat, bringSideChat, hasSideChats, hasSideComposer, loadSideChats, removeSideChat, showSideChat, stopSideAnswer, useStore, type Refused } from "../store.ts";
import { Confirm } from "../ui/Confirm.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { Refusal } from "../ui/Text.tsx";
import { SideExchange } from "./_components/SideExchange.tsx";
import { SideHead } from "./_components/SideHead.tsx";
import { answering, shownChat, sideAsked, sideChatKey, sideCommands, withAnswers } from "./_lib/sideChats.ts";
import styles from "./SideChats.module.scss";

/** How near its foot the list must be for a growing answer to keep it there. */
const FOLLOW_WITHIN = 120;

export function SideChats() {
  const threadId = useStore((s) => s.threadId) ?? "";
  const offered = useStore(hasSideChats);
  const list = useStore((s) => (s.sideChats?.threadId === s.threadId ? s.sideChats.chats : undefined));
  const answers = useStore((s) => s.sideAnswers);
  const picked = useStore((s) => s.sideShown[threadId]);
  useEffect(() => {
    if (offered) void loadSideChats();
  }, [threadId, offered]);
  const chats = useMemo(() => withAnswers(list ?? [], answers), [list, answers]);
  const shown = shownChat(chats, picked);
  const last = shown?.exchanges.at(-1);
  const [removing, setRemoving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  // What the box offers is the thread's: its CLI's commands and its skills, as its own composer reads them.
  const composed = useStore(hasSideComposer);
  const capabilities = useStore((s) => s.status?.capabilities);
  const reported = useStore((s) => (s.chat?.threadId === s.threadId ? s.chat.slashCommands : undefined));
  const threadCommands = useMemo(() => catalog("claude", reported, capabilities ?? []), [reported, capabilities]);
  const commands = useMemo(() => (composed ? sideCommands(threadCommands) : undefined), [composed, threadCommands]);
  const threadSkills = useStore((s) => s.threadSkills[threadId]);
  const skills = useMemo(
    () => (composed ? threadSkills?.filter((s) => s.userInvocable).map((s) => ({ name: s.name, description: s.description, origin: s.origin })) : undefined),
    [composed, threadSkills],
  );
  const shownId = shown?.id;
  const chatKey = sideChatKey(threadId, shownId);
  const waiting = shown ? answering(shown) : false;
  const cliListed = (reported?.length ?? 0) > 0;
  // Its `@` refers a question to the space's other threads, as the thread's own box does (tref2).
  const canRefer = composed && (capabilities?.includes("tref2") ?? false);
  const allThreads = useStore((s) => s.threads);
  const referable = useMemo(() => (canRefer && threadId ? threadOptions(allThreads, threadId, l10n.untitled) : undefined), [canRefer, allThreads, threadId]);
  const send = useCallback(
    async (text: string, files: string[], extras?: SendExtras): Promise<boolean> => {
      const refuse = (why: string) => (setRefused(why), false);
      setRefused(null);
      if (waiting) return refuse(l10n.side.stillAnswering);
      const asked = composed ? sideAsked(text, threadCommands, cliListed) : {};
      if (asked === "refused") return refuse(l10n.side.notForSideChat);
      try {
        await askSideChat(text, shownId, { files, command: asked.command, threadRefs: extras?.threadRefs });
        return true;
      } catch (e) {
        // A thread that has not spoken yet has no session to fork.
        return refuse((e as Refused).code === "chatUnavailable" ? l10n.side.noSession : (e as Error).message);
      }
    },
    [waiting, composed, threadCommands, cliListed, shownId],
  );
  const recall = useMemo<Recall>(
    () => ({ sent: () => (shown?.exchanges ?? []).map((e) => ({ id: e.id, text: parseTurn(e.question).text })).filter((sent) => sent.text.trim()) }),
    [shown],
  );
  // Under the box, clear of the lists that open over it.
  const why = useMemo(() => (refused ? <Refusal>{refused}</Refusal> : undefined), [refused]);
  // The box takes the caret for a side chat picked or started here. Opened, or on another thread, it leaves it in the thread's own box.
  const caretFor = useRef<string | null>(null);
  const pick = (sideChatId?: string) => {
    caretFor.current = sideChatKey(threadId, sideChatId);
    showSideChat(sideChatId);
  };

  // Its box ends on the line the thread's does, though only the thread's has a strip under it.
  const box = useFollowBoxLine();

  // A new question shows at once; an answer being written keeps the foot in view only while it is there already.
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [shown?.id, shown?.exchanges.length]);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_WITHIN) el.scrollTop = el.scrollHeight;
  }, [last?.answer]);

  if (!offered) {
    return (
      <EmptyState icon={MessagesSquare} headline={l10n.side.unavailableTitle} data-empty="side-chats-unavailable">
        {l10n.side.unavailableBody}
      </EmptyState>
    );
  }

  const bring = (what: { exchangeId?: string; full?: boolean }) => {
    if (!shown) return;
    setRefused(null);
    bringSideChat(shown.id, what).catch((e: Error) => setRefused(e.message));
  };
  const stop = last?.state === "running" && last.sideId ? () => stopSideAnswer(last.sideId!) : undefined;

  return (
    <div className={styles.panel} data-part="side-chats">
      <SideHead chats={chats} shown={shown} onPick={pick} onNew={() => pick()} onBring={(full) => bring({ full })} onRemove={() => setRemoving(true)} />
      {shown ? (
        <div className={styles.scroll} ref={scroll}>
          {shown.exchanges.map((exchange) => (
            <SideExchange key={exchange.id} exchange={exchange} onBring={() => bring({ exchangeId: exchange.id })} onStop={exchange === last ? stop : undefined} />
          ))}
        </div>
      ) : (
        // Nothing until the list is read, so a thread with side chats does not flash the empty words.
        <div className={styles.none}>
          {list !== undefined && (
            <EmptyState icon={MessagesSquare} headline={l10n.side.emptyTitle} data-empty="side-chats">
              {l10n.side.emptyBody}
            </EmptyState>
          )}
        </div>
      )}
      {/* Its draft is the side chat's, so words typed for one are not asked in another. */}
      <div className={styles.box} ref={box}>
        <Composer
          chatKey={chatKey}
          placeholder={shown ? l10n.side.followUp : l10n.side.ask}
          onSend={send}
          attach={composed}
          commands={commands}
          skills={skills}
          threads={referable}
          recall={recall}
          working={waiting}
          onStop={stop}
          takesCaret={caretFor.current === chatKey}
          foot={why}
        />
      </div>
      {removing && shown && (
        <Confirm title={l10n.side.removeTitle} body={l10n.side.removeBody} action={l10n.side.removeConfirm} danger onConfirm={() => removeSideChat(shown.id)} onClose={() => setRemoving(false)} />
      )}
    </div>
  );
}
