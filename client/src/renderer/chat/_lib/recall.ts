// The operator's earlier messages in a chat, for Up and Down in its composer.
import type { ChatMessage } from "../../../engine/wire.ts";
import { parseTurn } from "./attachments.ts";
import { withPending, type PendingSend } from "./pendingSends.ts";
import { parseQuoted } from "./quotes.ts";

/** One sent message's own words: the files and quotes it carried are not typed again. */
export type Sent = { id: string; text: string };

/** Where a composer reads them. It is asked as the key is pressed, so a reply being streamed draws nothing again. */
export type Recall = {
  /** Those held here, oldest first. */
  sent: () => Sent[];
  /** Brings the ones before them, where the chat comes in pages. */
  older?: () => Promise<unknown>;
};

/** The messages [messages] shows the operator sent, oldest first; the same words sent twice in a row are one. */
export function sentIn(messages: readonly ChatMessage[], pending?: readonly PendingSend[]): Sent[] {
  const out: Sent[] = [];
  for (const message of withPending(messages as ChatMessage[], pending)) {
    if (message.kind !== "user") continue;
    const { text } = parseQuoted(parseTurn(message.text).text);
    if (text.trim() && text !== out.at(-1)?.text) out.push({ id: message.id, text });
  }
  return out;
}

/** Where [at] is in [sent]: by its id, else by its words, since a message still on its way takes a new id as it lands. */
export function placeOf(sent: readonly Sent[], at: Sent): number {
  const byId = sent.findIndex((each) => each.id === at.id);
  return byId >= 0 ? byId : sent.findLastIndex((each) => each.text === at.text);
}

/**
 * Whether the caret at [at] is on the first (or last) line of [text] as it
 * is drawn, wrapped lines counted: there Up (or Down) has nowhere to go in
 * the text. [mirror] draws the same text at the same width.
 */
export function onEdgeLine(mirror: HTMLElement | null, text: string, at: number, edge: "first" | "last"): boolean {
  if ((edge === "first" ? text.slice(0, at) : text.slice(at)).includes("\n")) return false;
  const drawn = mirror?.firstChild;
  if (!drawn || text === "") return true;
  const top = (offset: number): number | null => {
    const range = document.createRange();
    range.setStart(drawn, offset);
    range.setEnd(drawn, offset + 1);
    return range.getClientRects()[0]?.top ?? null;
  };
  // The mirror ends in a zero-width space, so there is a character at the text's end too.
  const here = top(at < text.length && text[at] !== "\n" ? at : at === text.length ? at : at - 1);
  const there = top(edge === "first" ? 0 : text.length);
  return here === null || there === null || Math.abs(here - there) < 4;
}
