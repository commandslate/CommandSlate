// The phone page's side of `main/phone/server.ts`: POSTs of JSON, and one
// stream of events that is opened again whenever it ends.
import { PHONE_PATHS, type PhoneAct, type PhoneChat, type PhoneNews, type PhoneRefusal } from "../../../shared/phone.ts";

/** The server beats every 20 seconds; this long with nothing and the stream is dead. */
const SILENT_MS = 45_000;
const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 15_000;

/** A no from the server, by its reason; `offline` when there was no answer of its own. */
export class NotDone extends Error {
  readonly refused: PhoneRefusal | "offline";
  constructor(refused: PhoneRefusal | "offline", why = "") {
    super(why);
    this.refused = refused;
  }
}

export async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(40_000) }).catch(() => null);
  const said = (await response?.json().catch(() => null)) as (T & { refused?: PhoneRefusal; why?: string }) | null;
  if (!response || !said) throw new NotDone("offline");
  if (!response.ok) throw new NotDone(said.refused ?? "failed", said.why);
  return said;
}

export const act = (asked: PhoneAct): Promise<{ page?: PhoneChat }> => post(PHONE_PATHS.act, asked);

/** The events in [text] that are whole, and what is left of the next. */
function events(text: string): { news: PhoneNews[]; rest: string } {
  const blocks = text.split("\n\n");
  const rest = blocks.pop() ?? "";
  const news = blocks.flatMap((block) => {
    const event = /^event: (.*)$/m.exec(block)?.[1];
    const data = /^data: (.*)$/m.exec(block)?.[1];
    return event && data ? [{ event, data: JSON.parse(data) } as PhoneNews] : [];
  });
  return { news, rest };
}

/**
 * Follows the thread list, and [thread]'s chat, until the answer is called.
 * [onState] hears whether the computer is reached; `unpaired` ends it.
 */
export function follow(thread: string | null, on: { news: (news: PhoneNews) => void; state: (state: "online" | "offline" | "unpaired") => void }): () => void {
  let over = false;
  let wait = FIRST_WAIT_MS;
  let now: AbortController | null = null;
  let retry: number | undefined;

  const open = async () => {
    clearTimeout(retry);
    now?.abort();
    const mine = (now = new AbortController());
    let quiet = window.setTimeout(() => mine.abort(), SILENT_MS);
    try {
      const response = await fetch(PHONE_PATHS.live, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(thread ? { thread } : {}), signal: mine.signal });
      if (over || now !== mine) return;
      if (response.status === 401) return on.state("unpaired");
      if (response.ok && response.body) {
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let held = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (over || now !== mine) return;
          if (done) break;
          clearTimeout(quiet);
          quiet = window.setTimeout(() => mine.abort(), SILENT_MS);
          wait = FIRST_WAIT_MS;
          on.state("online");
          const read = events(held + value);
          held = read.rest;
          for (const news of read.news) on.news(news);
        }
      }
    } catch {
      // Out of reach, or silent for too long: tried again below.
    } finally {
      clearTimeout(quiet);
    }
    if (over || now !== mine) return;
    on.state("offline");
    retry = window.setTimeout(() => void open(), wait);
    wait = Math.min(wait * 2, LONGEST_WAIT_MS);
  };

  // A phone freezes a page in the background, and its stream dies unheard: looked at again, it starts afresh.
  let hiddenAt = 0;
  const seen = () => {
    if (document.visibilityState === "hidden") hiddenAt = Date.now();
    else if (Date.now() - hiddenAt > 5_000) void open();
  };
  const back = () => void open();
  document.addEventListener("visibilitychange", seen);
  window.addEventListener("online", back);
  void open();
  return () => {
    over = true;
    clearTimeout(retry);
    now?.abort();
    document.removeEventListener("visibilitychange", seen);
    window.removeEventListener("online", back);
  };
}
