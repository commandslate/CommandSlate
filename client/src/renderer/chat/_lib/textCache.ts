// What a reply's text was turned into (its parsed markdown, a highlighted
// block), kept by the text so a row scrolled back into view is drawn at once.
// A reply streams in as one text after another, each the last with more on
// the end; kept whole, one long reply would fill the cache with its own
// beginnings and push out every other row's. So a text that extends the one
// put in just before it takes that one's place. A fenced block's text always
// ends in a line break (the parse adds it), so the one before counts as
// extended when the new text starts with all of it but that.

export class TextCache<V> {
  private readonly kept = new Map<string, V>();
  private last: string | undefined;
  readonly size: number;

  constructor(size: number) {
    this.size = size;
  }

  get count(): number {
    return this.kept.size;
  }

  /** The value kept for [key], which becomes the newest. */
  get(key: string): V | undefined {
    const value = this.kept.get(key);
    if (value === undefined) return undefined;
    this.kept.delete(key);
    this.kept.set(key, value);
    return value;
  }

  set(key: string, value: V): void {
    const last = this.last;
    if (last !== undefined && last !== key && key.startsWith(last.endsWith("\n") ? last.slice(0, -1) : last)) this.kept.delete(last);
    this.kept.delete(key);
    this.kept.set(key, value);
    this.last = key;
    for (const old of this.kept.keys()) {
      if (this.kept.size <= this.size) break;
      this.kept.delete(old);
    }
  }
}
