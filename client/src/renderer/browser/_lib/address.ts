// What is typed in the address bar, as the URL the browser loads.

/** Hosts that are this machine or its network, which rarely serve https. */
const LOCAL = /^(localhost|127\.[\d.]+|0\.0\.0\.0|10\.[\d.]+|192\.168\.[\d.]+|\[::1\]|[^./:]+\.local)(:|\/|$)/i;

/**
 * "localhost:3000" is http, "example.com" is https, and an address that
 * already has a scheme is left alone. Only http and https load: null is
 * anything else, so a `file:` or `javascript:` address goes nowhere.
 */
export function toUrl(typed: string): string | null {
  const text = typed.trim();
  if (!text) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `${LOCAL.test(text) ? "http" : "https"}://${text}`;
  try {
    const url = new URL(withScheme);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * A web page file on this computer as the `file:` address that opens it; null
 * for any other kind of file. Only the operator's own pick becomes one: what
 * is typed, and what an agent asks for, goes through `toUrl`.
 */
export function fileUrl(path: string): string | null {
  if (!/\.(html?|xhtml|svg)$/i.test(path)) return null;
  const slashed = path.replace(/\\/g, "/");
  // A Windows drive path has no leading slash; a share (\\host\dir) names its host.
  const rooted = slashed.startsWith("//") ? `file:${slashed}` : `file://${slashed.startsWith("/") ? "" : "/"}${slashed}`;
  try {
    return new URL(rooted.replace(/[#?%]/g, encodeURIComponent)).href;
  } catch {
    return null;
  }
}

/** Whether [url] is a `file:` address of a web page file, the only kind the Browser loads from disk. */
export function isPageFileUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "file:" && /\.(html?|xhtml|svg)$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

/**
 * What Add server asks a thread's agent, as the operator's own message: an
 * agent's words, so not in `l10n`.
 */
export const ADD_SERVER_ASK =
  "Work out how this project's dev servers are started (its scripts, its README, a Makefile, docker compose, whatever it uses) and start them with `slatectl run start <project>`, or `slatectl run exec \"<command>\" --name <name>` for one that is not a listed project. Add `--open` only for the frontend, so it opens in the Browser. Tell me what you started and on which address.";

/** Whether [owner] is a thread's Browser, the one an agent's browser tools drive. */
export const isThreadOwner = (owner: string): boolean => owner.startsWith("thread:");
