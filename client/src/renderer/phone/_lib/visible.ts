// Characters that draw nothing or reorder what is around them: controls but
// for tab and newline, joiners and marks of direction, and tag characters.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e0fff}]/gu;

/** [text] with every hidden character written out as its code, so what is approved is what is read. */
export function visible(text: string): string {
  return text.replace(HIDDEN, (c) => `\\u${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`);
}

export const hasHidden = (text: string): boolean => visible(text) !== text;
