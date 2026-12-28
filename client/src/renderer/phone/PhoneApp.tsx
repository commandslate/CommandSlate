import { useCallback, useEffect, useRef, useState } from "react";

import { PAIR_FRAGMENT, type PhoneAct, type PhoneThread } from "../../shared/phone.ts";
import { applyUpdate, prependPage } from "../chat/_lib/chatSync.ts";
import { phoneWords as t } from "../l10n.ts";
import type { Chat } from "../store.ts";
import { ChatScreen } from "./_components/ChatScreen.tsx";
import { Notice } from "./_components/Notice.tsx";
import { Pairing } from "./_components/Pairing.tsx";
import { ThreadsScreen } from "./_components/ThreadsScreen.tsx";
import { act, follow, NotDone } from "./_lib/client.ts";
import styles from "./PhoneApp.module.scss";

/** Set once this phone has been let in, so a no afterwards reads as removed and not as never paired. */
const WAS_PAIRED = "cs-phone-paired";
const THREAD_FRAGMENT = "thread=";

const fragment = (name: string): string | null => {
  const hash = window.location.hash.slice(1);
  return hash.startsWith(name) ? decodeURIComponent(hash.slice(name.length)) : null;
};
const remembered = () => {
  try {
    return localStorage.getItem(WAS_PAIRED) === "1";
  } catch {
    return false;
  }
};
const remember = () => {
  try {
    localStorage.setItem(WAS_PAIRED, "1");
  } catch {
    // Private browsing without storage: a removed phone then reads as an unpaired one.
  }
};

/** The code in the link, taken out of the address at once so it stays in no history. */
function takeCode(): string | null {
  const code = fragment(PAIR_FRAGMENT);
  if (code !== null) window.history.replaceState(null, "", window.location.pathname);
  return code;
}

/** The thread the address names, which the phone's own Back button leaves. */
function useOpenThread(): [string | null, (id: string | null) => void] {
  const [thread, setThread] = useState(() => fragment(THREAD_FRAGMENT));
  useEffect(() => {
    const moved = () => setThread(fragment(THREAD_FRAGMENT));
    window.addEventListener("hashchange", moved);
    window.addEventListener("popstate", moved);
    return () => {
      window.removeEventListener("hashchange", moved);
      window.removeEventListener("popstate", moved);
    };
  }, []);
  const listed = useRef(false);
  const open = useCallback((id: string | null) => {
    if (id !== null) {
      listed.current = true;
      window.location.hash = THREAD_FRAGMENT + encodeURIComponent(id);
    } else if (listed.current) {
      listed.current = false;
      window.history.back();
    } else {
      // Opened by its address: there is no list behind it to go back to.
      window.history.replaceState(null, "", window.location.pathname);
      setThread(null);
    }
  }, []);
  return [thread, open];
}

export function PhoneApp() {
  const [code, setCode] = useState(takeCode);
  // A second scan in the same tab only changes the fragment.
  useEffect(() => {
    const scanned = () => {
      const next = takeCode();
      if (next !== null) setCode(next);
    };
    window.addEventListener("hashchange", scanned);
    return () => window.removeEventListener("hashchange", scanned);
  }, []);
  const [shut, setShut] = useState(false);
  if (code !== null)
    return (
      <Pairing
        key={code}
        code={code}
        onPaired={() => {
          remember();
          setShut(false);
          setCode(null);
        }}
      />
    );
  if (shut) return remembered() ? <Notice title={t.revokedTitle} words={t.revoked} mark="revoked" /> : <Notice title={t.pairTitle} words={t.unpaired} mark="unpaired" />;
  return <Paired onShut={() => setShut(true)} />;
}

function Paired(props: { onShut: () => void }) {
  const [thread, open] = useOpenThread();
  const [threads, setThreads] = useState<PhoneThread[] | null>(null);
  const [chat, setChat] = useState<Chat | null>(null);
  const [gone, setGone] = useState(false);
  const [offline, setOffline] = useState(false);
  const [engine, setEngine] = useState(true);
  const [again, setAgain] = useState(0);
  const shut = useRef(props.onShut);
  shut.current = props.onShut;
  // Read by the stream's handler, which outlives a render.
  const held = useRef<Chat | null>(null);
  const hold = (next: Chat | null) => {
    held.current = next;
    setChat(next);
  };

  useEffect(() => {
    hold(null);
    setGone(false);
  }, [thread]);

  useEffect(
    () =>
      follow(thread, {
        state: (state) => (state === "unpaired" ? shut.current() : setOffline(state === "offline")),
        news: (news) => {
          if (news.event === "revoked") shut.current();
          else if (news.event === "engine") setEngine(news.data.ready);
          else if (news.event === "threads") {
            remember();
            setThreads(news.data);
          } else if (news.event === "gone") setGone(true);
          // Followed in place: the thread it was is not there to go back to.
          else if (news.event === "moved") {
            if (news.data.from === thread) window.location.replace(`#${THREAD_FRAGMENT}${encodeURIComponent(news.data.to)}`);
          }
          // The page starts no thread, so it has no use for the projects.
          else if (news.event === "chat") {
            setGone(false);
            const next = applyUpdate(held.current, news.data as Parameters<typeof applyUpdate>[1]);
            // It does not follow from what is held, so the stream starts over with a whole one.
            if (next) hold(next);
            else setAgain((n) => n + 1);
          }
        },
      }),
    [thread, again],
  );

  const ask = useCallback(async (asked: PhoneAct) => {
    try {
      const { page } = await act(asked);
      if (page && asked.verb === "earlier" && held.current?.threadId === asked.thread) hold(prependPage(held.current, page as Parameters<typeof prependPage>[1], asked.before));
    } catch (error) {
      if (error instanceof NotDone && error.refused === "unpaired") shut.current();
      throw error;
    }
  }, []);

  const banner = offline ? t.offline : engine ? null : t.engineRestarting;
  return (
    <div className={styles.app}>
      {banner && (
        <div className={styles.banner} role="status" data-banner={offline ? "offline" : "engine"}>
          {banner}
        </div>
      )}
      {thread === null ? (
        <ThreadsScreen threads={threads} onOpen={open} />
      ) : (
        <ChatScreen key={thread} thread={thread} about={threads?.find((one) => one.id === thread)} chat={chat} gone={gone} away={offline || !engine} ask={ask} onBack={() => open(null)} />
      )}
    </div>
  );
}
