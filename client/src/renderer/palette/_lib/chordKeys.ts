/** A chord's keys, one cap each: `Ctrl+Shift+E` splits on its pluses, `⇧⌘E` into its modifier glyphs and the key. */
export function chordKeys(chord: string): string[] {
  if (chord.length > 1 && chord.includes("+")) return chord.split("+").filter(Boolean);
  const keys: string[] = [];
  let rest = chord;
  while (rest.length > 1 && "⌃⌥⇧⌘".includes(rest[0])) {
    keys.push(rest[0]);
    rest = rest.slice(1);
  }
  if (rest) keys.push(rest);
  return keys;
}
