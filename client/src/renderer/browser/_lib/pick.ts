// What the operator points at on a Browser page goes into the chat beside it:
// a quote that describes it, with a comment field of its own, and its picture
// as a file. Both wait in the composer until the message is sent.
import type { BrowserPick } from "../../../shared/browserControl.ts";
import { addQuote, quotesFor } from "../../chat/_lib/drafts.ts";
import { MAX_QUOTES, quotedText } from "../../chat/_lib/quotes.ts";
import { l10n } from "../../l10n.ts";
import { attachToComposer, getState, notify, pickOnBrowserPage, savePicture, toggleDeckMax } from "../../store.ts";

/** A pick as its quote says it to the agent: what it is first, as the chip shows that line. */
export function pickText(pick: BrowserPick): string {
  const n = Math.round;
  const { box, viewport } = pick;
  return quotedText(
    [
      pick.region ? `Region around ${pick.element}` : pick.element,
      `Selector: ${pick.selector}`,
      `Box: ${n(box.width)}x${n(box.height)} at ${n(box.x)},${n(box.y)} in a ${viewport.width}x${viewport.height} viewport`,
      pick.title && `Page title: ${pick.title}`,
      pick.text && `Text: ${pick.text}`,
      pick.styles && `Styles: ${pick.styles}`,
      `HTML:\n${pick.html}`,
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

/** Lets the operator pick on page [webContentsId] and puts the pick into chat [chatKey]'s composer. */
export async function pickInto(chatKey: string, webContentsId: number): Promise<void> {
  const full = () => quotesFor(chatKey).length >= MAX_QUOTES && (notify("warning", [l10n.cite.full(MAX_QUOTES)]), true);
  if (full()) return;
  const pick = await pickOnBrowserPage(webContentsId);
  if (!pick || full()) return;
  // A maximized deck hides the chat: it is restored first, so the composer is there to take the focus.
  if (getState().deckMax) toggleDeckMax();
  addQuote(chatKey, { source: { kind: "page", url: pick.url }, text: pickText(pick), comment: "" });
  if (!pick.picture) return;
  const file = await savePicture("png", pick.picture).catch(() => null);
  if (file) attachToComposer(chatKey, [file]);
}
