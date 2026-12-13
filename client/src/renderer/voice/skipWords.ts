// Dictation's words to skip: fillers ("um", "ah") and any phrase the operator
// lists, taken out of a transcript whatever engine made it. Pure, so tested.

/** Fillers taken out of a transcript until the operator sets their own list. */
export const DEFAULT_SKIP_WORDS = ["um", "ah"];

/** A token's word without the punctuation around it, lower-cased. */
const coreOf = (token: string) => token.replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "").toLowerCase();

const endsSentence = (token: string) => /[.!?]$/.test(token);

/**
 * [text] without [words]: each a word or a phrase, matched whole and
 * case-blind, with the commas it carries. One that started a sentence passes
 * its capital to the next word, and one that ended a sentence passes its full
 * stop back to the word before.
 */
export function stripSkipWords(text: string, words: string[]): string {
  const phrases = [...new Set(words.map((w) => w.trim().toLowerCase()).filter(Boolean))]
    .map((w) => w.split(/\s+/).map(coreOf))
    // Longest first, so "you know" wins over "you".
    .sort((a, b) => b.length - a.length);
  if (phrases.length === 0) return text;
  const tokens = text.split(/\s+/).filter(Boolean);
  const cores = tokens.map(coreOf);
  const kept: string[] = [];
  let capitalNext = false;
  let droppedLast = false;
  for (let index = 0; index < tokens.length; ) {
    const phrase = phrases.find((p) => p.every((word, at) => cores[index + at] === word));
    if (!phrase) {
      const token = tokens[index]!;
      kept.push(capitalNext ? token.replace(/\p{Ll}/u, (c) => c.toUpperCase()) : token);
      capitalNext = false;
      droppedLast = false;
      index++;
      continue;
    }
    const first = tokens[index]!;
    const last = tokens[index + phrase.length - 1]!;
    const before = kept.at(-1);
    const end = /[.!?]+$/.exec(last)?.[0];
    if (end && before !== undefined && !endsSentence(before)) kept[kept.length - 1] = before.replace(/[,;:]+$/, "") + end;
    else if ((before === undefined || endsSentence(before)) && /^\p{Lu}/u.test(first.replace(/^[^\p{L}]+/u, ""))) capitalNext = true;
    droppedLast = true;
    index += phrase.length;
  }
  // A filler that ended the take leaves no dangling comma behind it.
  const tail = kept.at(-1);
  if (droppedLast && tail !== undefined) kept[kept.length - 1] = tail.replace(/[,;:]+$/, "");
  return kept.join(" ");
}
