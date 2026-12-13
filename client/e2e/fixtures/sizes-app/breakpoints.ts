// The test app's breakpoints, shared by its page and its tests. The CSS in
// index.html uses the same edges, so the badge and the grid change together.

export const BREAKPOINTS = [
  { name: "xs", min: 0, columns: 1 },
  { name: "sm", min: 480, columns: 2 },
  { name: "md", min: 768, columns: 3 },
  { name: "lg", min: 1024, columns: 4 },
  { name: "xl", min: 1280, columns: 6 },
] as const;

export type Breakpoint = (typeof BREAKPOINTS)[number];

/** The breakpoint a page [width] CSS pixels wide is in. */
export function breakpointOf(width: number): Breakpoint {
  let found: Breakpoint = BREAKPOINTS[0];
  for (const b of BREAKPOINTS) if (width >= b.min) found = b;
  return found;
}

/** What the URL field holds, as a page to wrap: "localhost:3000" is http, a bare host https; null when it is not an http(s) page. */
export function toPageUrl(typed: string): string | null {
  const text = typed.trim();
  if (!text) return null;
  const local = /^(localhost|127\.[\d.]+|\[::1\])(:|\/|$)/i.test(text);
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `${local ? "http" : "https"}://${text}`;
  try {
    const url = new URL(withScheme);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}
