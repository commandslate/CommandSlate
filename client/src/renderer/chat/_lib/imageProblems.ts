// What the chat says about a picture, and the sizes it draws one at. The
// engine decides what is wrong with a picture (readChatImage's probe); this only picks the app's words for its problem.
// Nothing here reads the store, so it is tested on its own.
import type { ChatImage } from "../../../engine/wire.ts";
import { formatBytes } from "../../lib/bytes.ts";
import { leaf } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { isImage } from "./attachments.ts";

/** A picture as the chat holds it: where it is, and what its probe found. */
export type Picture = ChatImage;

/** Why a picture cannot be shown. */
export type ImageProblem = NonNullable<ChatImage["problem"]>;

const words = l10n.chatImages;

/** For the "too large" sentence. */
export const MAX_PREVIEW_BYTES = 48 * 1024 * 1024;

/** The side of a grouped thumbnail; four fit across the operator bubble. */
export const THUMB_PX = 92;
/** A message with one picture gets a wider, still bounded, preview. */
export const SOLO = { width: 272, height: 176 };
/** Thumbnails shown before the rest fold into a "+N" tile: two rows. */
export const MAX_VISIBLE = 8;
/** The composer's thumbnail. */
export const CHIP_PX = 40;

/** Pictures named by path alone (a send not in the transcript yet, the composer's files): the probe is the read's. */
export function picturesOf(paths: string[]): Picture[] {
  return paths.filter(isImage).map((path) => ({ path, name: leaf(path) }));
}

/** What is wrong with this file. */
export function headline(problem: ImageProblem): string {
  switch (problem) {
    case "missing":
      return words.fileNotFound;
    case "denied":
      return words.permissionDenied;
    case "notImage":
      return words.notASupportedImage;
    case "tooLarge":
      return words.tooLargeToPreview;
    case "unreadable":
      return words.couldNotReadTheFile;
  }
}

/** What the operator can do about it. */
export function explanation(problem: ImageProblem, bytes?: number): string {
  switch (problem) {
    case "missing":
      return words.nothingIsAtThisPath;
    case "denied":
      return words.notAllowedToRead;
    case "notImage":
      return words.notAnImage;
    case "tooLarge":
      return words.overTheCeiling(formatBytes(bytes ?? 0), formatBytes(MAX_PREVIEW_BYTES));
    case "unreadable":
      return words.readingFailed;
  }
}

/**
 * The OS's words for a failure. An unreadable picture with none is one whose
 * data would not decode: the engine gives every read error its OS message.
 */
export function detailOf(problem: ImageProblem, detail?: string): string | undefined {
  return detail ?? (problem === "unreadable" ? words.couldNotDecode : undefined);
}

export { formatBytes };
